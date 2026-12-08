const { createHash, createHmac, timingSafeEqual } = require('node:crypto');

const cookieName = '__Host-campus-researcher';
const sessionSeconds = 12 * 60 * 60;
const sign = (password, value) => createHmac('sha256', password).update(value).digest('base64url');
const digest = (value) => createHash('sha256').update(value).digest();
const matches = (actual, expected) => timingSafeEqual(digest(actual), digest(expected));

function accessToken(password) {
  return sign(password, 'campus-researcher-access-v1');
}

function sessionCookie(token, password) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)
      || !matches(token, accessToken(password))) return null;
  const expires = Math.floor(Date.now() / 1000) + sessionSeconds;
  const signature = sign(password, `campus-researcher-session-v1:${expires}`);
  return `${cookieName}=${expires}.${signature}; Path=/; Max-Age=${sessionSeconds}; Secure; HttpOnly; SameSite=Lax`;
}

function isResearcher(request, password) {
  const cookie = (request.headers.cookie ?? '').split(';')
    .map((value) => value.trim()).find((value) => value.startsWith(cookieName + '='));
  const session = /^(\d{10})\.([A-Za-z0-9_-]{43})$/.exec(cookie?.slice(cookieName.length + 1) ?? '');
  if (session && Number(session[1]) > Date.now() / 1000
      && matches(session[2], sign(password, `campus-researcher-session-v1:${session[1]}`))) return true;

  const encoded = /^Basic (\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
  return Boolean(encoded && matches(Buffer.from(encoded, 'base64'), `researcher:${password}`));
}

module.exports = { accessToken, sessionCookie, isResearcher };
