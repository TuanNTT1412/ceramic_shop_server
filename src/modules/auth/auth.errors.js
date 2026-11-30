function authError(status, appCode, message) {
  return Object.assign(new Error(message), { status, appCode });
}

module.exports = { authError };
