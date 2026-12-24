import { Server } from 'socket.io';
import jwt from 'jsonwebtoken';
import { getUserById } from '../models/user.model.js';
import { createMessage } from '../models/message.model.js';
import eventEmitter from './eventEmitter.js';

// Same format the chat UI uses
const roomFor = (a, b) => [String(a), String(b)].sort().join('_');

export function attachSocket(httpServer, corsOrigin) {
  const io = new Server(httpServer, {
    cors: { origin: corsOrigin, methods: ['GET', 'POST'] },
  });

  // Every socket must present a valid login token
  io.use((socket, next) => {
    try {
      const decoded = jwt.verify(socket.handshake.auth?.token, process.env.JWT_SECRET);
      const user = getUserById(decoded.userId || decoded.id);
      if (!user || !user.is_active) return next(new Error('Authentication required'));
      socket.data.userId = user.id;
      socket.data.expiresAt = decoded.exp * 1000;
      next();
    } catch {
      next(new Error('Authentication required'));
    }
  });

  io.on('connection', (socket) => {
    const me = socket.data.userId;
    // Notification room is derived from the token, not from anything the client sends
    socket.join(`user:${me}`);

    // The connection ends when the login token does
    const expiry = setTimeout(() => socket.disconnect(true), Math.max(0, socket.data.expiresAt - Date.now()));
    socket.on('disconnect', () => clearTimeout(expiry));

    socket.on('joinConversation', (conversationId) => {
      const ids = String(conversationId).split('_');
      if (ids.length === 2 && ids.includes(String(me))) socket.join(roomFor(...ids));
    });

    socket.on('sendMessage', (data) => {
      try {
        const receiver = Number(data?.receiver);
        const content = typeof data?.content === 'string' ? data.content.trim() : '';
        if (!content || content.length > 5000 || !getUserById(receiver)) return;

        const room = roomFor(me, receiver);
        const message = createMessage({
          conversationId: room,
          sender: me,
          receiver,
          content,
          messageType: 'text',
        });
        io.to(room).emit('receiveMessage', message);
      } catch (error) {
        console.error('Error saving message:', error);
      }
    });

    socket.on('leaveConversation', (conversationId) => {
      socket.leave(String(conversationId));
    });
  });

  eventEmitter.on('userDeactivated', (userId) => io.in(`user:${userId}`).disconnectSockets(true));

  // Booking status changes emitted by controllers
  eventEmitter.on('bookingStatusChanged', ({ booking, userId, newStatus }) => {
    io.to(`user:${userId}`).emit('bookingNotification', {
      title: 'Booking Update',
      message: `Your booking #${booking.id} status changed to "${newStatus}"`,
      bookingId: booking.id,
      status: newStatus,
      timestamp: new Date().toISOString(),
    });
  });

  return io;
}
