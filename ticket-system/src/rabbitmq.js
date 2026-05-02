const amqp = require('amqplib');
const logger = require('./utils/logger');
require('dotenv').config();

const RABBITMQ_URL = process.env.RABBITMQ_URL || 'amqp://guest:guest@127.0.0.1:5672';
const QUEUE_NAME = 'ticket_queue';

let connection = null;
let channel = null;

/**
 * Establishes connection to RabbitMQ and creates a channel.
 * Asserts the ticket_queue with durable: true for message persistence.
 * 
 * @returns {Promise<{connection: Object, channel: Object}>} RabbitMQ connection and channel
 */
async function connectRabbitMQ() {
  try {
    connection = await amqp.connect(RABBITMQ_URL);
    channel = await connection.createChannel();

    // Assert queue with durable: true — messages survive broker restart
    await channel.assertQueue(QUEUE_NAME, { durable: true });

    logger.info(`RabbitMQ connected. Queue '${QUEUE_NAME}' asserted (durable: true).`);
    return { connection, channel };
  } catch (err) {
    logger.error(`RabbitMQ connection error: ${err.message}`);
    throw err;
  }
}

/**
 * Publishes a ticket purchase request to the RabbitMQ queue (Producer).
 * 
 * ==================== SEMAPHORE PRODUCER SIDE ====================
 * Each message represents a single purchase request.
 * The queue acts as a bounded buffer — the consumer (worker.js)
 * limits concurrency via prefetch(1), implementing Binary Semaphore
 * behavior where only ONE message is processed at a time.
 * ================================================================
 * 
 * @param {string} buyerId - Unique identifier for the buyer
 * @returns {Promise<boolean>} True if message was successfully enqueued
 */
async function publishToQueue(buyerId) {
  try {
    if (!channel) {
      await connectRabbitMQ();
    }

    const message = JSON.stringify({
      buyerId,
      timestamp: Date.now(),
      action: 'buy_ticket',
    });

    // Send message to queue with persistent: true (survives broker restart)
    const sent = channel.sendToQueue(QUEUE_NAME, Buffer.from(message), {
      persistent: true,
    });

    if (sent) {
      logger.debug(`[QUEUE] Message enqueued for buyer: ${buyerId}`);
    } else {
      logger.warn(`[QUEUE] Failed to enqueue message for buyer: ${buyerId}`);
    }

    return sent;
  } catch (err) {
    logger.error(`[QUEUE] Publish error: ${err.message}`);
    return false;
  }
}

/**
 * Gets the current RabbitMQ channel, connecting if necessary.
 * @returns {Promise<Object>} The RabbitMQ channel
 */
async function getChannel() {
  if (!channel) {
    await connectRabbitMQ();
  }
  return channel;
}

/**
 * Gracefully closes the RabbitMQ connection and channel.
 * @returns {Promise<void>}
 */
async function closeRabbitMQ() {
  try {
    if (channel) {
      await channel.close();
      channel = null;
    }
    if (connection) {
      await connection.close();
      connection = null;
    }
    logger.info('RabbitMQ connection closed gracefully.');
  } catch (err) {
    logger.error(`RabbitMQ close error: ${err.message}`);
  }
}

module.exports = {
  connectRabbitMQ,
  publishToQueue,
  getChannel,
  closeRabbitMQ,
  QUEUE_NAME,
};
