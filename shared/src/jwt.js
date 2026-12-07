import jwt from 'jsonwebtoken';

const issuer = 'bookify-user';
const audience = 'bookify-services';
const lifetime = 24 * 60 * 60;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createToken(user, sessionId, config) {
  return jwt.sign({ name: user.name }, config.jwtSecret, {
    algorithm: 'HS256', subject: user.id, jwtid: sessionId,
    issuer, audience, expiresIn: lifetime,
  });
}

export function verifyToken(token, config) {
  try {
    const { header, payload } = jwt.verify(token, config.jwtSecret, {
      algorithms: ['HS256'], issuer, audience, maxAge: lifetime, complete: true,
    });
    const now = Math.floor(Date.now() / 1000);
    if (header.typ !== 'JWT' || !uuidPattern.test(payload.sub ?? '') || !uuidPattern.test(payload.jti ?? '') ||
        typeof payload.name !== 'string' || payload.name.length < 1 || payload.name.length > 200 ||
        !Number.isInteger(payload.iat) || !Number.isInteger(payload.exp) ||
        payload.iat > now || payload.exp <= payload.iat || payload.exp - payload.iat > lifetime) {
      throw new Error('Invalid JWT claims');
    }
    return payload;
  } catch (error) {
    const expired = error.name === 'TokenExpiredError';
    throw Object.assign(new Error(expired ? 'JWT has expired; log in again' : 'Invalid JWT'), {
      status: 401, code: expired ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN',
    });
  }
}
