import { createApp } from '../server/app.js';

// Vercel runs this Express app as a single serverless function.
// vercel.json rewrites every /api/* request here.
export default createApp();
