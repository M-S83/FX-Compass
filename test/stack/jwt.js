import { createHmac } from 'node:crypto';
export function jwt(role, sub) {
  const e = (x) => Buffer.from(JSON.stringify(x)).toString('base64url');
  const h = `${e({ alg: 'HS256', typ: 'JWT' })}.${e({ role, sub, exp: 4102444800 })}`;
  return `${h}.${createHmac('sha256', process.env.JWT_SECRET).update(h).digest('base64url')}`;
}
if (process.argv[2]) console.log(jwt(process.argv[2]));
