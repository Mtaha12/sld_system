import mongoose from 'mongoose';
import { backfillAllMissingUniqueIds } from '../utils/backfillUniqueIds.js';
import { computeAndPersistCitationStats } from '../controllers/caseController.js';

let isConnecting = false;
let reconnectTimer = null;
let watchdogTimer = null;
let listenersAttached = false;
let startupTasksDone = false;

const MONGO_OPTIONS = {
  maxPoolSize: parseInt(process.env.DB_MAX_POOL_SIZE, 10) || 50,
  minPoolSize: parseInt(process.env.DB_MIN_POOL_SIZE, 10) || 5,
  maxIdleTimeMS: parseInt(process.env.DB_MAX_IDLE_MS, 10) || 300000,
  socketTimeoutMS: 45000,
  connectTimeoutMS: 15000,
  serverSelectionTimeoutMS: 15000,
  heartbeatFrequencyMS: 10000,
  retryWrites: true,
  retryReads: true,
  family: 4, // Use IPv4 to avoid unnecessary IPv6 DNS lookup stalls
};

const ensureOptimalIndexes = async () => {
  try {
    const Case = (await import('../models/Case.js')).default;
    await Case.collection.createIndex({ isDeleted: 1, sldNumberInt: -1 }, { background: true });
    await Case.collection.createIndex({ isDeleted: 1, sldNumberInt: 1 }, { background: true });
    await Case.collection.createIndex({ isDeleted: 1, dated: -1, sldNumberInt: -1 }, { background: true });
    await Case.collection.createIndex({ isDeleted: 1, court: 1, sldNumberInt: -1 }, { background: true });
    await Case.collection.createIndex({ isDeleted: 1, caseNumber: 1 }, { background: true });

    const Statute = (await import('../models/Statute.js')).default;
    await Statute.collection.createIndex({ isDeleted: 1, srNumberInt: -1 }, { background: true });
    await Statute.collection.createIndex({ isDeleted: 1, law: 1, srNumberInt: -1 }, { background: true });

    const Notification = (await import('../models/Notification.js')).default;
    await Notification.collection.createIndex({ isDeleted: 1, srNumberInt: -1 }, { background: true });
    await Notification.collection.createIndex({ isDeleted: 1, year: -1, srNumberInt: -1 }, { background: true });

    // Ensure email index on users allows multiple accounts with distinct usernames
    try {
      const User = (await import('../models/User.js')).default;
      const userIndexes = await User.collection.indexes();
      const uniqueEmailIndex = userIndexes.find(
        (idx) => (idx.name === 'email_1' || (idx.key && idx.key.email)) && idx.unique
      );
      if (uniqueEmailIndex) {
        console.log(`[SLD System Backend] Dropping legacy unique index '${uniqueEmailIndex.name}' on users collection...`);
        await User.collection.dropIndex(uniqueEmailIndex.name);
        console.log('[SLD System Backend] Dropped unique email index. Creating non-unique index on email...');
        await User.collection.createIndex({ email: 1 }, { background: true });
      }
    } catch (uErr) {
      // Collection may be empty or index already non-unique; non-fatal
    }
  } catch (err) {
    console.warn('[Index Ensure Warning]:', err.message);
  }
};

const runStartupTasksOnce = () => {
  if (startupTasksDone) return;
  startupTasksDone = true;

  ensureOptimalIndexes().catch(() => {});

  backfillAllMissingUniqueIds().catch((err) => {
    console.error(`[Unique ID Backfill Error]: ${err.message}`);
  });

  computeAndPersistCitationStats().catch((err) => {
    console.warn(`[Citation Stats Warmup Warning]: ${err.message}`);
  });
};

const scheduleReconnect = (delayMs = 3000) => {
  if (reconnectTimer || mongoose.connection.readyState === 1 || mongoose.connection.readyState === 2) {
    return;
  }
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (mongoose.connection.readyState === 0) {
      connectDB(Math.min(delayMs * 1.5, 15000));
    }
  }, delayMs);
  if (typeof reconnectTimer.unref === 'function') {
    reconnectTimer.unref();
  }
};

const attachLifecycleListeners = () => {
  if (listenersAttached) return;
  listenersAttached = true;

  mongoose.connection.on('connected', () => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    console.log(`[SLD System Backend] MongoDB Connected: ${mongoose.connection.host}`);
    runStartupTasksOnce();
  });

  mongoose.connection.on('disconnected', () => {
    console.warn('[SLD System Backend] MongoDB connection lost. Scheduling automatic reconnect...');
    scheduleReconnect(3000);
  });

  mongoose.connection.on('reconnected', () => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    console.log('[SLD System Backend] MongoDB reconnected successfully.');
  });

  mongoose.connection.on('error', (err) => {
    console.error('[SLD System Backend] MongoDB runtime connection error:', err.message);
    if (mongoose.connection.readyState === 0) {
      scheduleReconnect(5000);
    }
  });

  // Periodic keep-alive watchdog guarantees VPS DB never stays disconnected after transient restarts
  if (!watchdogTimer) {
    watchdogTimer = setInterval(() => {
      if (process.env.MONGODB_URI && mongoose.connection.readyState === 0 && !isConnecting) {
        console.warn('[SLD System Backend] Watchdog detected disconnected MongoDB. Attempting reconnect...');
        connectDB(5000);
      }
    }, 30000);
    if (typeof watchdogTimer.unref === 'function') {
      watchdogTimer.unref();
    }
  }
};

/**
 * Establishes and maintains a persistent connection to the MongoDB database.
 */
const connectDB = async (retryDelayMs = 3000) => {
  const mongoUri = process.env.MONGODB_URI;

  if (!mongoUri) {
    console.error('[MongoDB Error] MONGODB_URI is not defined in the environment variables.');
    console.warn('[MongoDB Warning] Server is starting without database connection. MONGODB_URI is required for full functionality.');
    return;
  }

  attachLifecycleListeners();

  if (isConnecting || mongoose.connection.readyState === 1 || mongoose.connection.readyState === 2) {
    return;
  }

  isConnecting = true;
  try {
    await mongoose.connect(mongoUri, MONGO_OPTIONS);
    runStartupTasksOnce();
  } catch (error) {
    console.error(`[SLD System Backend] Database Connection Failed: ${error.message}`);
    // Never exit PM2 process on transient DB boot/restart errors; retry with backoff until connected
    scheduleReconnect(retryDelayMs);
  } finally {
    isConnecting = false;
  }
};

export default connectDB;
