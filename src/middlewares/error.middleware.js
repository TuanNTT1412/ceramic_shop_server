const logger = require('../config/logger')

const errorHandler = (err, req, res, next) => {
  const status = err.status || 500
  if (status >= 500) logger.error(err.appCode || 'Request failed')
  const message = status >= 500 && !err.appCode ? 'Internal Server Error' : err.message

  res.status(status).json({
    success: false,
    message,
    ...(err.appCode ? { code: err.appCode } : {})
  })
}

module.exports = errorHandler
