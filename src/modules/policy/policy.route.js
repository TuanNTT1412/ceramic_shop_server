const express = require('express');
const { Role } = require('@prisma/client');
const { authenticate, authorize } = require('../../middlewares/auth.middleware');
const validate = require('../../middlewares/validate.middleware');
const controller = require('./policy.controller');
const schemas = require('./policy.validation');

const publicRouter = express.Router();
publicRouter.get('/', controller.listPublished);
publicRouter.get('/:code', controller.getPublished);

const adminRouter = express.Router();
adminRouter.use(authenticate, authorize(Role.ADMIN));
adminRouter.get('/', controller.listPolicies);
adminRouter.get('/:code', controller.getPolicy);
adminRouter.post('/', validate(schemas.createPolicy), controller.createPolicy);
adminRouter.patch('/:code/draft', validate(schemas.saveDraft), controller.saveDraft);
adminRouter.post('/:code/publish', controller.publishPolicy);
adminRouter.post('/:code/withdraw', controller.withdrawPolicy);

module.exports = { publicRouter, adminRouter };
