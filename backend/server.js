import dotenv from "dotenv";
import { createServer } from 'http';
import app from './app.js';
import { attachSocket } from './services/socket.js';

dotenv.config();

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.startsWith('change-me')) {
  console.error('Set JWT_SECRET in .env to a random value. With the example value anyone can forge an admin login.');
  process.exit(1);
}

const PORT = process.env.PORT || 3000;
const corsOrigin = process.env.CORS_ORIGIN || "http://localhost:5173";

const httpServer = createServer(app);
attachSocket(httpServer, corsOrigin);

httpServer.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
