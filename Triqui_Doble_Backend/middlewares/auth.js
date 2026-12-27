import jwt from 'jsonwebtoken';

export const getJwtSecret = () => {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error('JWT_SECRET debe estar configurado y tener al menos 32 caracteres.');
  }
  return secret;
};

export const signAuthToken = (user) => {
  return jwt.sign(
    { sub: String(user._id), username: user.username },
    getJwtSecret(),
    { expiresIn: '2h' }
  );
};

export const verifyAuthToken = (token) => {
  if (!token || typeof token !== 'string') {
    throw new Error('Token requerido');
  }
  const payload = jwt.verify(token, getJwtSecret());
  if (!payload || typeof payload !== 'object' || !payload.username) {
    throw new Error('Token inválido');
  }
  return payload;
};

export const requireAuth = (req, res, next) => {
  const authHeader = req.headers?.authorization ?? '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ msg: 'No autorizado' });
  }

  const token = authHeader.slice(7).trim();
  try {
    const payload = verifyAuthToken(token);
    req.user = { id: payload.sub, username: payload.username };
    next();
  } catch {
    return res.status(401).json({ msg: 'No autorizado' });
  }
};
