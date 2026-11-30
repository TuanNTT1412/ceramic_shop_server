const authService = require('./auth.service')
const accountActionService = require('./account-action.service')

const register = async (req, res, next) => {
  try {
    const user = await authService.register(req.body)
    res.status(201).json({ success: true, data: user })
  } catch (err) {
    next(err)
  }
}

const login = async (req, res, next) => {
  try {
    const result = await authService.login(req.body)
    res.json({ success: true, data: result })
  } catch (err) {
    next(err)
  }
}

const refresh = async (req, res, next) => {
  try {
    const { refreshToken } = req.body
    const result = await authService.refresh(refreshToken)
    res.json({ success: true, data: result })
  } catch (err) {
    next(err)
  }
}

const logout = async (req, res, next) => {
  try {
    const { refreshToken } = req.body
    await authService.logout(refreshToken)
    res.json({ success: true, message: 'Đăng xuất thành công' })
  } catch (err) {
    next(err)
  }
}

const requestLink = (purpose) => (req, res) => {
  // Return the same response without waiting on provider latency.
  res.status(202).json({ success: true, message: 'Nếu tài khoản đủ điều kiện, bạn sẽ nhận được email hướng dẫn.' })
  void accountActionService.requestPublicAction(req.body.email, purpose).catch(() => console.warn('Account email request failed', purpose))
}

const confirmLink = (purpose) => async (req, res, next) => {
  try {
    await accountActionService.consumeAction(req.body.token, purpose, req.body.password)
    res.json({ success: true })
  } catch (err) {
    next(err)
  }
}

const checkLink = (purpose) => async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store')
    await accountActionService.checkAction(req.body.token, purpose)
    res.json({ success: true })
  } catch (err) {
    next(err)
  }
}

module.exports = { register, login, refresh, logout, requestLink, confirmLink, checkLink }