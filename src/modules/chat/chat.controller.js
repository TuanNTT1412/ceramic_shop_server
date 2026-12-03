const service = require('./chat.service');
const { listModels } = require('./chat.client');
const schemas = require('./chat.validation');

const id = req => schemas.parse(schemas.identifier, req.params.id);
const user = req => req.user.userId;
const respond = (res, data, status = 200) => res.status(status).json({ success: true, data });

exports.models = async (_req, res) => respond(res, await listModels());
exports.list = async (req, res) => respond(res,
  await service.listConversations(user(req), schemas.parse(schemas.conversationQuery, req.query)));
exports.create = async (req, res) => respond(res, await service.createConversation(user(req), req.body), 201);
exports.get = async (req, res) => respond(res, await service.getConversation(user(req), id(req)));
exports.patch = async (req, res) => respond(res, await service.patchConversation(user(req), id(req), req.body));
exports.remove = async (req, res) => {
  await service.deleteConversation(user(req), id(req));
  res.status(204).end();
};
exports.messages = async (req, res) => respond(res,
  await service.listMessages(user(req), id(req), schemas.parse(schemas.messageQuery, req.query)));
exports.send = async (req, res) => {
  const result = await service.sendMessage(user(req), id(req), req.body);
  return respond(res, result, result.replayed ? 200 : 201);
};
