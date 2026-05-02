const Redis = require('ioredis');
const { v4: uuidv4 } = require('uuid');
const logger = require('./utils/logger');
require('dotenv').config();

/**
 * Redis client instance connected via REDIS_URL from environment.
 * Used for ticket stock management and distributed locking.
 */
const redis = new Redis(process.env.REDIS_URL || 'redis://127.0.0.1:6379');

redis.on('connect', () => {
  logger.info('Redis connected successfully');
});

redis.on('error', (err) => {
  logger.error(`Redis connection error: ${err.message}`);
});

// ============================================================
// KEY CONSTANTS
// ============================================================
const TICKET_KEY = 'sisa_tiket';
const LOCK_KEY = 'lock:ticket';
const LOCK_TTL = 5000; // Lock expires after 5 seconds (PX milliseconds)

// ============================================================
// Lua script for atomic lock release (check-and-delete).
// This ensures only the lock owner can release the lock,
// preventing accidental release of another process's lock.
// ============================================================
const UNLOCK_SCRIPT = `
  if redis.call("get", KEYS[1]) == ARGV[1] then
    return redis.call("del", KEYS[1])
  else
    return 0
  end
`;

/**
 * Initializes the ticket stock in Redis.
 * Sets the 'sisa_tiket' key to the initial ticket count.
 * @param {number} count - Initial number of tickets
 * @returns {Promise<void>}
 */
async function initTicketStock(count) {
  try {
    await redis.set(TICKET_KEY, count);
    logger.info(`Ticket stock initialized: ${count}`);
  } catch (err) {
    logger.error(`Failed to initialize ticket stock: ${err.message}`);
    throw err;
  }
}

/**
 * Gets the current ticket stock from Redis.
 * @returns {Promise<number>} Current remaining tickets
 */
async function getTicketStock() {
  try {
    const stock = await redis.get(TICKET_KEY);
    return parseInt(stock, 10) || 0;
  } catch (err) {
    logger.error(`Failed to get ticket stock: ${err.message}`);
    throw err;
  }
}

/**
 * Acquires a distributed lock using Redis SET NX PX (Mutex).
 * 
 * ===================== CRITICAL SECTION ENTRY =====================
 * This function implements the Mutex acquisition phase.
 * SET NX ensures only ONE process can hold the lock at any time.
 * PX sets an automatic expiration to prevent deadlocks.
 * =================================================================
 * 
 * @param {number} retries - Max retry attempts (default: 20)
 * @param {number} baseDelay - Base delay in ms for exponential backoff (default: 50)
 * @returns {Promise<string|null>} Lock identifier (UUID) if acquired, null if failed
 */
async function acquireLock(retries = 20, baseDelay = 50) {
  const lockValue = uuidv4(); // Unique identifier for this lock holder

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      // ===================== MUTEX ACQUISITION =====================
      // SET lock:ticket <uuid> NX PX 5000
      // NX = Only set if key does NOT exist (atomic mutual exclusion)
      // PX = Auto-expire after 5000ms (deadlock prevention)
      // =============================================================
      const result = await redis.set(LOCK_KEY, lockValue, 'PX', LOCK_TTL, 'NX');

      if (result === 'OK') {
        logger.debug(`Lock acquired (attempt ${attempt + 1}), id: ${lockValue.substring(0, 8)}...`);
        return lockValue;
      }

      // Lock is held by another process — retry with exponential backoff + jitter
      if (attempt < retries) {
        // Cap the exponential growth at 500ms, add random jitter to reduce contention
        const delay = Math.min(baseDelay * Math.pow(2, attempt), 500) + Math.random() * 50;
        logger.debug(`Lock busy, retrying in ${Math.round(delay)}ms (attempt ${attempt + 1}/${retries})`);
        await sleep(delay);
      }
    } catch (err) {
      logger.error(`Lock acquisition error (attempt ${attempt + 1}): ${err.message}`);
      if (attempt < retries) {
        const delay = Math.min(baseDelay * Math.pow(2, attempt), 500) + Math.random() * 50;
        await sleep(delay);
      }
    }
  }

  logger.warn('Failed to acquire lock after all retries');
  return null;
}

/**
 * Releases a distributed lock using Lua script (atomic check-and-delete).
 * 
 * ===================== CRITICAL SECTION EXIT =====================
 * Uses Lua script to atomically verify ownership before deletion.
 * This prevents Process A from accidentally deleting Process B's lock.
 * ================================================================
 * 
 * @param {string} lockValue - The UUID used when acquiring the lock
 * @returns {Promise<boolean>} True if lock was successfully released
 */
async function releaseLock(lockValue) {
  try {
    // ===================== ATOMIC UNLOCK =====================
    // Lua script ensures GET + DEL is atomic:
    //   if GET lock:ticket == lockValue then DEL lock:ticket
    // This prevents race condition in lock release itself.
    // =========================================================
    const result = await redis.eval(UNLOCK_SCRIPT, 1, LOCK_KEY, lockValue);
    const released = result === 1;
    if (released) {
      logger.debug(`Lock released, id: ${lockValue.substring(0, 8)}...`);
    } else {
      logger.warn(`Lock release failed (not owner or expired), id: ${lockValue.substring(0, 8)}...`);
    }
    return released;
  } catch (err) {
    logger.error(`Lock release error: ${err.message}`);
    return false;
  }
}

/**
 * Buys a ticket WITHOUT any locking mechanism (UNSAFE - Race Condition prone).
 * 
 * ==================== RACE CONDITION DEMONSTRATION ====================
 * This function has NO mutual exclusion. Multiple concurrent calls can:
 *   1. Read sisa_tiket = 1 simultaneously
 *   2. Both pass the check (stock > 0)
 *   3. Both decrement → sisa_tiket becomes -1 (OVERSELLING!)
 * The gap between GET and DECRBY is the CRITICAL SECTION without protection.
 * =====================================================================
 * 
 * @param {string} buyerId - Unique identifier for the buyer
 * @returns {Promise<{success: boolean, message: string, stock: number, buyerId: string}>}
 */
async function buyTicketUnsafe(buyerId) {
  try {
    // ===================== UNPROTECTED CRITICAL SECTION START =====================
    // RACE CONDITION: Multiple processes can read the same stock value here
    const stock = await redis.get(TICKET_KEY);
    const currentStock = parseInt(stock, 10);

    if (currentStock <= 0) {
      return { success: false, message: 'Tickets sold out', stock: currentStock, buyerId };
    }

    // RACE CONDITION: Another process may have decremented between GET and DECRBY
    // This gap is the vulnerability — no atomicity guarantee across operations
    const newStock = await redis.decrby(TICKET_KEY, 1);
    // ===================== UNPROTECTED CRITICAL SECTION END =======================

    logger.info(`[UNSAFE] Buyer ${buyerId} purchased ticket. Remaining: ${newStock}`);
    return { success: true, message: 'Ticket purchased (unsafe)', stock: newStock, buyerId };
  } catch (err) {
    logger.error(`[UNSAFE] Purchase error for ${buyerId}: ${err.message}`);
    return { success: false, message: err.message, stock: -1, buyerId };
  }
}

/**
 * Buys a ticket WITH Redis Distributed Lock (Mutex) — SAFE from race conditions.
 * 
 * ==================== MUTEX-PROTECTED PURCHASE ====================
 * This function wraps the entire read-check-decrement sequence inside
 * a distributed lock, ensuring mutual exclusion across all processes.
 * Only ONE process can execute the critical section at any time.
 * =================================================================
 * 
 * @param {string} buyerId - Unique identifier for the buyer
 * @returns {Promise<{success: boolean, message: string, stock: number, buyerId: string}>}
 */
async function buyTicketSafe(buyerId) {
  let lockValue = null;

  try {
    // Step 1: Acquire distributed lock (Mutex entry)
    lockValue = await acquireLock();
    if (!lockValue) {
      return { success: false, message: 'Could not acquire lock (server busy)', stock: -1, buyerId };
    }

    // ===================== PROTECTED CRITICAL SECTION START =====================
    // Only ONE process can execute this block at a time (Mutex guarantee).
    // The lock ensures atomicity of the read → check → decrement sequence.

    const stock = await redis.get(TICKET_KEY);
    const currentStock = parseInt(stock, 10);

    if (currentStock <= 0) {
      return { success: false, message: 'Tickets sold out', stock: currentStock, buyerId };
    }

    // Safe decrement — no other process can interfere while we hold the lock
    const newStock = await redis.decrby(TICKET_KEY, 1);
    // ===================== PROTECTED CRITICAL SECTION END =======================

    logger.info(`[SAFE] Buyer ${buyerId} purchased ticket. Remaining: ${newStock}`);
    return { success: true, message: 'Ticket purchased (mutex-safe)', stock: newStock, buyerId };
  } catch (err) {
    logger.error(`[SAFE] Purchase error for ${buyerId}: ${err.message}`);
    return { success: false, message: err.message, stock: -1, buyerId };
  } finally {
    // Step 2: Always release the lock (Mutex exit)
    if (lockValue) {
      await releaseLock(lockValue);
    }
  }
}

/**
 * Sleeps for the specified duration.
 * @param {number} ms - Duration in milliseconds
 * @returns {Promise<void>}
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = {
  redis,
  initTicketStock,
  getTicketStock,
  acquireLock,
  releaseLock,
  buyTicketUnsafe,
  buyTicketSafe,
  TICKET_KEY,
};
