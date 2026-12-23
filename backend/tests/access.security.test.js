import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer } from 'http';
import { rmSync } from 'fs';
import { fileURLToPath } from 'url';
import { io as connect } from 'socket.io-client';
import { app, request, registerAndLogin, createAdminAndLogin } from './helpers.js';
import { createService } from '../models/service.model.js';
import { createTechnician, addTechnicianService } from '../models/technician.model.js';
import { attachSocket } from '../services/socket.js';
import eventEmitter from '../services/eventEmitter.js';

const auth = (who) => ({ Authorization: `Bearer ${who.token}` });
let customer, stranger, admin, tech, otherTech, profile, service;

async function makeTechnician() {
  const who = await registerAndLogin({ role: 'technician' });
  const technician = createTechnician({ userId: who.id, experience: 3, hourlyRate: 20 });
  addTechnicianService(technician.id, service.id);
  return { who, technician };
}

async function book(extra = {}) {
  const res = await request(app).post('/api/bookings').set(auth(customer)).send({
    user: customer.id,
    service: service.id,
    description: 'The kitchen sink is leaking badly',
    preferredDate: '2099-01-01',
    preferredTime: '10:00',
    address: '12 Example Street',
    ...extra,
  });
  expect(res.status).toBe(201);
  return res.body;
}

beforeAll(async () => {
  service = createService({
    name: 'Leak repair', category: 'plumbing', description: 'Fixing leaking pipes',
    estimatedPrice: { min: 10, max: 100 }, estimatedDuration: 60, image: '',
  });
  customer = await registerAndLogin();
  stranger = await registerAndLogin();
  admin = await createAdminAndLogin();
  ({ who: tech, technician: profile } = await makeTechnician());
  ({ who: otherTech } = await makeTechnician());
});

describe('access control', () => {
  it('never exposes hashes or contact details publicly', async () => {
    const res = await request(app).get('/api/technicians');
    expect(res.status).toBe(200);
    for (const t of res.body) {
      expect(Object.keys(t.userData).sort()).toEqual(['id', 'name', 'picture']);
    }
    const booking = await book();
    const single = await request(app).get(`/api/bookings/single/${booking.id}`).set(auth(customer));
    expect(single.body.userData).not.toHaveProperty('password');
  });

  it('stops other users changing or cancelling a booking', async () => {
    const booking = await book();
    const update = await request(app).put(`/api/bookings/${booking.id}`).set(auth(stranger)).send({ address: 'Somewhere else' });
    expect(update.status).toBe(403);
    const remove = await request(app).delete(`/api/bookings/${booking.id}`).set(auth(stranger));
    expect(remove.status).toBe(403);
  });

  it('keeps status and price out of customer edits', async () => {
    const booking = await book();
    const res = await request(app).put(`/api/bookings/${booking.id}`).set(auth(customer))
      .send({ status: 'completed', finalCost: 1, address: 'New address 5' });
    expect(res.body.status).toBe('pending');
    expect(res.body.finalCost).toBeNull();
    expect(res.body.address).toBe('New address 5');
  });

  it('ignores a technician id supplied in the request body', async () => {
    const booking = await book({ technician: profile.id });
    const res = await request(app).patch(`/api/bookings/technician/${booking.id}/status`)
      .set(auth(otherTech)).send({ status: 'accepted', userId: tech.id });
    expect(res.status).toBe(403);
  });

  it('stops a technician overwriting another technician profile', async () => {
    const res = await request(app).post('/api/technicians').set(auth(otherTech))
      .send({ userId: tech.id, services: [service.id], experience: 1, hourlyRate: 1 });
    expect(res.status).toBe(403);
  });

  it('runs bid, payment, invoice, warranty and review with server-side prices and owners', async () => {
    const booking = await book({ isBidding: true });
    const bid = await request(app).post('/api/bids').set(auth(tech))
      .send({ booking: booking.id, technician: tech.id, bidAmount: 80, estimatedDuration: 2 });
    expect(bid.status).toBe(201);
    expect((await request(app).get(`/api/bids/booking/${booking.id}`).set(auth(stranger))).status).toBe(403);
    expect((await request(app).put(`/api/bids/${bid.body.bid.id}/accept`).set(auth(customer))).status).toBe(200);

    for (const status of ['in-progress', 'completed']) {
      const res = await request(app).patch(`/api/bookings/technician/${booking.id}/status`).set(auth(tech)).send({ status });
      expect(res.status).toBe(200);
    }

    const pay = (who, amount) => request(app).post('/api/payments').set(auth(who))
      .send({ booking: booking.id, amount, paymentMethod: 'card' });
    expect((await pay(stranger, 80)).status).toBe(403);
    expect((await pay(customer, 1)).status).toBe(400);
    const payment = await pay(customer, 80);
    expect(payment.status).toBe(201);
    expect(payment.body.payment.technician).toBe(profile.id);
    const processed = await request(app).put(`/api/payments/${payment.body.payment.id}/process`)
      .set(auth(admin)).send({ transactionId: 'txn-1', gatewayResponse: 'ok' });
    expect(processed.status).toBe(200);

    const invoice = await request(app).post(`/api/invoices/booking/${booking.id}`).set(auth(admin));
    expect(invoice.status).toBe(201);
    expect(invoice.body.invoice.totalAmount).toBe(80);
    expect((await request(app).post(`/api/warranties/booking/${booking.id}`).set(auth(admin))).status).toBe(201);
    const list = await request(app).get(`/api/warranties/user/${customer.id}`).set(auth(customer));
    expect(list.status).toBe(200);

    const review = (who) => request(app).post('/api/reviews').set(auth(who))
      .send({ booking: booking.id, rating: { overall: 5 }, isAnonymous: true });
    expect((await review(stranger)).status).toBe(403);
    const made = await review(customer);
    expect(made.status).toBe(201);
    const respond = (who) => request(app).put(`/api/reviews/${made.body.review.id}/respond`)
      .set(auth(who)).send({ comment: 'Thank you' });
    expect((await respond(otherTech)).status).toBe(403);
    expect((await respond(tech)).status).toBe(200);
    const shown = await request(app).get(`/api/reviews/technician/${profile.id}`);
    expect(shown.body.reviews[0].userData).toBeNull();
    expect(shown.body.reviews[0]).not.toHaveProperty('user');
  });
});

describe('documents, contact details and notifications', () => {
  async function completedDocs() {
    const booking = await book({ technician: profile.id });
    // Admin completes it without sending a completion date
    const done = await request(app).put(`/api/bookings/${booking.id}`).set(auth(admin)).send({ status: 'completed', finalCost: 50 });
    expect(done.body.completedAt).toBeTruthy();
    await request(app).post('/api/payments').set(auth(customer)).send({ booking: booking.id, amount: 50, paymentMethod: 'cash' });
    const invoice = await request(app).post(`/api/invoices/booking/${booking.id}`).set(auth(admin));
    const warranty = await request(app).post(`/api/warranties/booking/${booking.id}`).set(auth(admin));
    return [`/api/invoices/${invoice.body.invoice.id}/pdf`, `/api/warranties/${warranty.body.warranty.id}/pdf`];
  }

  it('serves invoice and warranty PDFs only to their owner or an admin', async () => {
    for (const route of await completedDocs()) {
      const { pdfUrl } = (await request(app).get(route).set(auth(customer))).body;
      const file = fileURLToPath(new URL(`..${pdfUrl}`, import.meta.url));
      try {
        expect((await request(app).get(pdfUrl)).status).toBe(401);
        expect((await request(app).get(pdfUrl).set(auth(stranger))).status).toBe(404);
        for (const sneaky of [
          pdfUrl.replace('/uploads/', '/uploads/bookings/..%2f'),
          pdfUrl.replace('/uploads/', '/uploads//'),
          pdfUrl.replace('invoices', '%69nvoices').replace('warranties', '%77arranties'),
          pdfUrl.replace('/uploads/', '/UPLOADS/'),
        ]) {
          expect((await request(app).get(sneaky)).headers['content-type']).not.toBe('application/pdf');
        }
        for (const who of [customer, admin]) {
          const res = await request(app).get(pdfUrl).set(auth(who));
          expect(res.status).toBe(200);
          expect(res.headers['content-type']).toBe('application/pdf');
        }
      } finally {
        rmSync(file, { force: true });
      }
    }
  });

  it('shows customer contact details only to the assigned technician', async () => {
    const booking = await book();
    const pending = async (who) => (await request(app)
      .get(`/api/bookings/technician/${who.id}/bookings?status=pending`).set(auth(who))).body.find((b) => b.id === booking.id);
    expect(Object.keys((await pending(tech)).userData).sort()).toEqual(['id', 'name', 'picture']);
    await request(app).patch(`/api/bookings/technician/${booking.id}/status`).set(auth(tech)).send({ status: 'accepted' });
    const mine = await request(app).get(`/api/bookings/technician/${tech.id}/bookings?status=accepted`).set(auth(tech));
    expect(mine.body.find((b) => b.id === booking.id).userData.phone).toBeTruthy();
  });

  it('does not tell the customer a request was cancelled when one technician declines it', async () => {
    const booking = await book();
    const events = [];
    const listen = (e) => events.push(e.newStatus);
    eventEmitter.on('bookingStatusChanged', listen);
    const patch = (status) => request(app).patch(`/api/bookings/technician/${booking.id}/status`).set(auth(tech)).send({ status });
    expect((await patch('cancelled')).body.status).toBe('pending');
    expect((await patch('accepted')).body.status).toBe('accepted');
    eventEmitter.off('bookingStatusChanged', listen);
    expect(events).toEqual(['accepted']);
  });

  it('lists only open jobs for bidding', async () => {
    const booking = await book({ isBidding: true });
    const listed = async () => (await request(app).get('/api/bookings/bidding-bookings').set(auth(tech))).body.bookings
      .some((b) => b.id === booking.id);
    expect(await listed()).toBe(true);
    await request(app).delete(`/api/bookings/${booking.id}`).set(auth(customer));
    expect(await listed()).toBe(false);
  });

  it('reaches bulk cancel and saves an images-only edit', async () => {
    const booking = await book();
    const edit = await request(app).put(`/api/bookings/${booking.id}`).set(auth(customer)).send({ images: ['a.png'] });
    expect(edit.body.images).toEqual(['a.png']);
    const bulk = await request(app).put('/api/bookings/bulk-cancel').set(auth(admin)).send({ bookingIds: [booking.id] });
    expect(bulk.status).toBe(200);
    expect(bulk.body.cancelledCount).toBe(1);
  });
});

describe('sockets', () => {
  let server, url;
  const clients = [];
  const client = (token) => {
    const c = connect(url, { auth: { token }, transports: ['websocket'], reconnection: false });
    clients.push(c);
    return c;
  };
  const once = (c, event) => new Promise((resolve) => c.once(event, resolve));

  beforeAll(async () => {
    server = createServer();
    attachSocket(server, '*');
    await new Promise((resolve) => server.listen(0, resolve));
    url = `http://localhost:${server.address().port}`;
  });
  afterAll(() => {
    clients.forEach((c) => c.close());
    server.close();
  });

  it('rejects a connection without a token', async () => {
    const error = await once(client(undefined), 'connect_error');
    expect(error.message).toBe('Authentication required');
  });

  it('sends as the token owner and only to participants', async () => {
    const a = client(customer.token);
    const b = client(tech.token);
    const eve = client(stranger.token);
    await Promise.all([a, b, eve].map((c) => once(c, 'connect')));
    const room = [String(customer.id), String(tech.id)].sort().join('_');
    let leaked = false;
    eve.on('receiveMessage', () => { leaked = true; });
    eve.emit('joinConversation', room);
    b.emit('joinConversation', room);
    await new Promise((r) => setTimeout(r, 100));
    const received = once(b, 'receiveMessage');
    a.emit('sendMessage', { sender: stranger.id, receiver: tech.id, content: 'hello' });
    expect((await received).sender).toBe(customer.id);
    await new Promise((r) => setTimeout(r, 100));
    expect(leaked).toBe(false);
  });
});
