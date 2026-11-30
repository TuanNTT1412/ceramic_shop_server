const jwt = require('jsonwebtoken')
const prisma = require('../config/db')

const authenticate = async (req, res, next) => {
  const authHeader = req.headers.authorization
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ success: false, message: 'Chưa đăng nhập' })
  }

  const token = authHeader.split(' ')[1]
  let payload
  try {
    payload = jwt.verify(token, process.env.JWT_ACCESS_SECRET)
  } catch {
    return res.status(401).json({ success: false, message: 'Token không hợp lệ hoặc đã hết hạn' })
  }
  if (typeof payload?.userId !== 'string' || typeof payload.role !== 'string') {
    return res.status(401).json({ success: false, message: 'Phiên đăng nhập không hợp lệ' })
  }
  try {
    const user = await prisma.user.findUnique({
      where: { id: payload.userId },
      select: { isActive: true, emailVerified: true, sessionVersion: true, role: true },
    })
    if (!user?.isActive || !user.emailVerified || user.sessionVersion !== (payload.version ?? 0)) {
      return res.status(401).json({ success: false, message: 'Phiên đăng nhập không còn hiệu lực' })
    }
    req.user = { ...payload, role: user.role }
    next()
  } catch (error) {
    next(error)
  }
}

const authorize = (...roles) => (req, res, next) => {
  if (!roles.includes(req.user.role)) {
    return res.status(403).json({ success: false, message: 'Không có quyền truy cập' })
  }
  next()
}

module.exports = { authenticate, authorize }
