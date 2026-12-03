const express = require('express');
const { Role } = require('@prisma/client');
const { authenticate, authorize } = require('../../middlewares/auth.middleware');
const validate = require('../../middlewares/validate.middleware');
const service = require('./attribute.service');
const schemas = require('./attribute.validation');

const router = express.Router();

function browse(schema, load) {
  return async (req, res) => {
    const query = schema.safeParse(req.query);
    if (!query.success) {
      throw service.attributeError(400, 'ATTRIBUTE_QUERY_INVALID', 'Bộ lọc thuộc tính không hợp lệ');
    }
    res.json({ success: true, data: await load(query.data) });
  };
}

router.use(authenticate);
router.get('/types', authorize(Role.ADMIN, Role.STAFF), browse(schemas.browseTypes, service.listTypes));
router.get('/values', authorize(Role.ADMIN, Role.STAFF), browse(schemas.browseValues, service.listValues));
router.post('/values', authorize(Role.ADMIN), validate(schemas.createValue), async (req, res) => {
  res.status(201).json({ success: true, data: await service.createValue(req.body) });
});
router.patch('/values/:id', authorize(Role.ADMIN), validate(schemas.updateValue), async (req, res) => {
  res.json({ success: true, data: await service.updateValue(req.params.id, req.body) });
});

module.exports = router;
