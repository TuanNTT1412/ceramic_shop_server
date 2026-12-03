const { randomUUID } = require('node:crypto');
const prisma = require('../../config/db');
const runtime = require('./chat.client');

const UNTITLED = 'Cuộc trò chuyện mới';
const publicConversation = { id: true, title: true, selectedModel: true, createdAt: true, updatedAt: true };

function missing() {
  return runtime.chatError(404, 'CHAT_CONVERSATION_NOT_FOUND', 'Không tìm thấy cuộc hội thoại.');
}

function busy() {
  return runtime.chatError(409, 'CHAT_TURN_IN_PROGRESS', 'Cuộc hội thoại đang xử lý một câu hỏi.');
}

function keyConflict() {
  return runtime.chatError(409, 'CHAT_REQUEST_ID_CONFLICT', 'Mã lượt gửi đã dùng cho câu hỏi khác.');
}

const available = now => ({ OR: [{ turnToken: null }, { turnExpiresAt: { lte: now } }] });

async function owned(db, userId, id, select = publicConversation) {
  const row = await db.chatConversation.findFirst({ where: { id, userId }, select });
  if (!row) throw missing();
  return row;
}

async function allowedModel(requested) {
  const models = await runtime.listModels();
  const model = models.find(row => row.enabled && (requested ? row.id === requested : row.default));
  if (!model) throw runtime.chatError(400, 'CHAT_INVALID_MODEL', 'Model chatbot không được phép sử dụng.');
  return model.id;
}

async function createConversation(userId, input) {
  const selectedModel = await allowedModel(input.selectedModel);
  return prisma.chatConversation.create({
    data: { userId, title: input.title || UNTITLED, selectedModel }, select: publicConversation,
  });
}

async function listConversations(userId, { limit, cursor }) {
  const pivot = cursor ? await owned(prisma, userId, cursor) : null;
  const page = await prisma.chatConversation.findMany({
    where: { userId, ...(pivot && { OR: [{ updatedAt: { lt: pivot.updatedAt } },
      { updatedAt: pivot.updatedAt, id: { lt: pivot.id } }] }) },
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], take: limit + 1, select: publicConversation,
  });
  const conversations = page.slice(0, limit);
  return { conversations, nextCursor: page.length > limit ? conversations.at(-1).id : null };
}

async function patchConversation(userId, id, input) {
  await owned(prisma, userId, id);
  const data = { ...input };
  if (data.selectedModel) data.selectedModel = await allowedModel(data.selectedModel);
  return prisma.$transaction(async tx => {
    const { count } = await tx.chatConversation.updateMany({ where: { id, userId }, data });
    if (!count) throw missing();
    return owned(tx, userId, id);
  });
}

async function deleteConversation(userId, id) {
  const { count } = await prisma.chatConversation.deleteMany({ where: { id, userId, ...available(new Date()) } });
  if (count) return;
  await owned(prisma, userId, id);
  throw busy();
}

async function listMessages(userId, id, { limit, before }) {
  return prisma.$transaction(async tx => {
    await owned(tx, userId, id);
    const rows = await tx.chatMessage.findMany({
      where: { conversationId: id, conversation: { userId }, ...(before && { sequence: { lt: before } }) },
      orderBy: { sequence: 'desc' }, take: limit + 1,
    });
    const messages = rows.slice(0, limit).reverse();
    return { messages, nextBefore: rows.length > limit ? messages[0].sequence : null };
  });
}

async function previousTurn(db, userId, conversationId, requestId, question) {
  const rows = await db.chatMessage.findMany({ where: { conversationId, requestId, conversation: { userId } } });
  const userMessage = rows.find(row => row.role === 'USER');
  if (userMessage && userMessage.content !== question) throw keyConflict();
  const assistantMessage = rows.find(row => row.role === 'ASSISTANT');
  return { userMessage, assistantMessage };
}

async function reserve(userId, id, question, requestId) {
  await owned(prisma, userId, id);
  const completed = await previousTurn(prisma, userId, id, requestId, question);
  if (completed.assistantMessage) return { ...completed, replayed: true };
  const timeout = runtime.timeoutMs();
  const token = randomUUID();
  return prisma.$transaction(async tx => {
    const now = new Date();
    const { count } = await tx.chatConversation.updateMany({
      where: { id, userId, ...available(now) },
      data: { turnToken: token, turnExpiresAt: new Date(now.getTime() + timeout + 15000) },
    });
    if (!count) {
      await owned(tx, userId, id);
      throw busy();
    }
    const row = await owned(tx, userId, id, {
      nextSequence: true, contextState: true, selectedModel: true, title: true,
    });
    const prior = await previousTurn(tx, userId, id, requestId, question);
    if (prior.assistantMessage) {
      await tx.chatConversation.updateMany({ where: { id, userId, turnToken: token },
        data: { turnToken: null, turnExpiresAt: null } });
      return { ...prior, replayed: true };
    }
    if (prior.userMessage) {
      if (prior.userMessage.sequence !== row.nextSequence - 1) {
        throw runtime.chatError(409, 'CHAT_RETRY_SUPERSEDED', 'Lượt này đã cũ. Hãy gửi lại với mã lượt mới.');
      }
      return { userMessage: prior.userMessage, state: row.contextState, token };
    }
    const title = row.nextSequence === 0 && row.title === UNTITLED
      ? Array.from(question.replace(/\s+/g, ' ')).slice(0, 60).join('') : row.title;
    await tx.chatConversation.updateMany({ where: { id, userId, turnToken: token },
      data: { nextSequence: { increment: 2 }, title } });
    const userMessage = await tx.chatMessage.create({ data: {
      conversationId: id, requestId, role: 'USER', content: question,
      requestedModel: row.selectedModel, sequence: row.nextSequence + 1,
    } });
    return { userMessage, state: row.contextState, token };
  });
}

async function sendMessage(userId, id, { question, requestId }) {
  const turn = await reserve(userId, id, question, requestId);
  if (turn.replayed) return turn;
  const { token, userMessage, state } = turn;
  try {
    const result = await runtime.ask(question, userMessage.requestedModel, state);
    return await prisma.$transaction(async tx => {
      const { count } = await tx.chatConversation.updateMany({
        where: { id, userId, turnToken: token, turnExpiresAt: { gt: new Date() } },
        data: { contextState: result.conversationState, turnToken: null, turnExpiresAt: null },
      });
      if (!count) throw runtime.chatError(409, 'CHAT_TURN_EXPIRED', 'Lượt xử lý đã hết hạn. Bạn có thể gửi lại.');
      const assistantMessage = await tx.chatMessage.create({ data: {
        conversationId: id, requestId, role: 'ASSISTANT', content: result.answer, sequence: userMessage.sequence + 1,
        requestedModel: result.requestedModel, usedModel: result.usedModel, resultStatus: result.status,
        citations: result.citations, products: result.products, clarification: result.clarification, warnings: result.warnings,
      } });
      return { userMessage, assistantMessage, replayed: false };
    });
  } catch (error) {
    // Expiry allows recovery even if this cleanup cannot reach PostgreSQL.
    await prisma.chatConversation.updateMany({ where: { id, userId, turnToken: token },
      data: { turnToken: null, turnExpiresAt: null } }).catch(() => {});
    throw error;
  }
}

module.exports = { createConversation, listConversations, getConversation: (userId, id) => owned(prisma, userId, id),
  patchConversation, deleteConversation, listMessages, sendMessage };
