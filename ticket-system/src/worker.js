const amqp = require('amqplib');
const logger = require('./utils/logger');
const { redis, TICKET_KEY } = require('./redis');
require('dotenv').config();

const RABBITMQ_URL = process.env.RABBITMQ_URL || 'amqp://guest:guest@127.0.0.1:5672';
const QUEUE_NAME = 'ticket_queue';

/**
 * RabbitMQ Consumer Worker — Binary Semaphore via prefetch(1).
 * 
 * prefetch(1) limits to ONE unacked message at a time:
 *   - Receiving msg = semaphore.acquire()
 *   - channel.ack(msg) = semaphore.release()
 */
async function startWorker() {
  try {
    const connection = await amqp.connect(RABBITMQ_URL);
    const channel = await connection.createChannel();
    await channel.assertQueue(QUEUE_NAME, { durable: true });

    // ===== SEMAPHORE INIT: prefetch(1) = Binary Semaphore, permit=1 =====
    channel.prefetch(1);

    logger.info(`[WORKER] Started. prefetch(1) — Binary Semaphore active.`);

    channel.consume(QUEUE_NAME, async (msg) => {
      if (!msg) return;
      try {
        const { buyerId } = JSON.parse(msg.content.toString());

        // ===== PROTECTED CRITICAL SECTION START =====
        const currentStock = parseInt(await redis.get(TICKET_KEY), 10);
        if (currentStock <= 0) {
          logger.warn(`[WORKER] Sold out. Buyer ${buyerId} rejected.`);
          channel.ack(msg);
          return;
        }
        const newStock = await redis.decrby(TICKET_KEY, 1);
        if (newStock < 0) {
          await redis.incrby(TICKET_KEY, 1);
          logger.error(`[WORKER] Negative stock rollback for ${buyerId}`);
          channel.ack(msg);
          return;
        }
        // ===== PROTECTED CRITICAL SECTION END =====

        logger.info(`[WORKER] Buyer ${buyerId} purchased. Remaining: ${newStock}`);
        // ===== SEMAPHORE RELEASE: ack returns the permit =====
        channel.ack(msg);
      } catch (err) {
        logger.error(`[WORKER] Error: ${err.message}`);
        channel.nack(msg, false, true);
      }
    });

    process.on('SIGINT', async () => {
      await channel.close();
      await connection.close();
      await redis.quit();
      process.exit(0);
    });
  } catch (err) {
    logger.error(`[WORKER] Fatal: ${err.message}`);
    process.exit(1);
  }
}

startWorker();
