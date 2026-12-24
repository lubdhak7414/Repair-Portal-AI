import express from "express";
import dotenv from "dotenv";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { getDb } from "./config/db.js";
import apiRoutes from "./routes/index.js";
import cors from "cors";
import { authenticate } from './middleware/auth.js';
import { errorHandler } from './middleware/error-handler.js';
import { getInvoiceByNumber } from './models/invoice.model.js';
import { getWarrantyByNumber } from './models/warranty.model.js';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

dotenv.config();

const __dirname = dirname(fileURLToPath(import.meta.url));

const app = express();
const corsOrigin = process.env.CORS_ORIGIN || "http://localhost:5173";

// Rate limiting is skipped under tests so the suite stays deterministic.
const skipRateLimit = () => process.env.NODE_ENV === 'test';

// ---- Security Headers ----
app.use(helmet());

// ---- CORS Configuration ----
// Before the rate limiters, so a 429 is readable by the browser
app.use(cors({ origin: corsOrigin }));

// Behind a reverse proxy, set TRUST_PROXY (e.g. 1) so each visitor gets their own limit
const trustProxy = process.env.TRUST_PROXY;
if (trustProxy) app.set('trust proxy', /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy);

// ---- Rate Limiting ----
const limiter = (options) => rateLimit({
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => skipRateLimit() || req.method === 'OPTIONS',
  ...options,
});

app.use(limiter({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: Number(process.env.RATE_LIMIT_MAX) || 1000,
  message: { message: 'Too many requests, please try again later.' },
}));

// Strict limit on failed logins only
app.post('/api/users/login', limiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  skipSuccessfulRequests: true,
  message: { message: 'Too many failed login attempts, please try again later.' },
}));

// Stricter limiter for AI diagnosis endpoint (5 req/min)
const aiLimiter = limiter({
  windowMs: 60 * 1000, // 1 minute
  max: 5,
  message: { message: 'Too many diagnosis requests. Please wait before trying again.' },
});

// Middleware — single express.json
app.use(express.json({ limit: '10mb' }));
// Requests without a body reach the handlers as an empty object
app.use((req, res, next) => {
  req.body ??= {};
  next();
});

// Booking images are public. Invoice and warranty PDFs hold customer details, so
// they need a login token and are only sent to their owner or an admin.
const UPLOADS_DIR = join(__dirname, 'uploads');
app.use('/uploads/bookings', express.static(join(UPLOADS_DIR, 'bookings')));

const servePdf = (folder, findByNumber) => (req, res, next) => {
  const record = findByNumber(req.params.file.replace(/\.pdf$/, ''));
  if (!record?.pdfUrl || (req.user.role !== 'admin' && record.user !== req.user.id)) {
    return res.status(404).json({ message: 'File not found' });
  }
  res.sendFile(record.pdfUrl.split('/').pop(), { root: join(UPLOADS_DIR, folder) }, (err) => {
    if (err) next(err);
  });
};
app.get('/uploads/invoices/:file', authenticate, servePdf('invoices', getInvoiceByNumber));
app.get('/uploads/warranties/:file', authenticate, servePdf('warranties', getWarrantyByNumber));

// Initialize DB
getDb();

// Apply AI rate limiter before the diagnosis route
app.use("/api/diagnosis", aiLimiter);

// API Routes — single mount point
app.use("/api", apiRoutes);

// Health check
app.get("/", (req, res) => {
  res.send("Server is up and running!");
});

// Error handler (must be last middleware)
app.use(errorHandler);

export default app;
