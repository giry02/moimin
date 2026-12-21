/** Transactional verification mail. Recipient and code are supplied only by the
 * authenticated enrollment/reset pipeline; the client cannot choose mail content. */
export function createMailDelivery(env = process.env, fetcher = fetch) {
  const { MOIMIN_MAIL_URL: url, MOIMIN_MAIL_TOKEN: token, MOIMIN_RESEND_API_KEY: resendKey,
    MOIMIN_BREVO_API_KEY: brevoKey, MOIMIN_MAIL_FROM: from } = env;
  if (((url || token) && (resendKey || brevoKey || from)) || (resendKey && brevoKey)) throw new Error('Select one mail provider.');
  if (url || token) {
    if (!url || !token) return;
    const target = new URL(url);
    if (target.protocol !== 'https:' || target.username || target.password) throw new Error('invalid-mail-endpoint');
    return async ({ email, code, purpose = 'signup' }) => {
      const response = await fetcher(target, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ email, code, purpose, expiresInSeconds: 600 }),
      });
      await response.body?.cancel();
      if (!response.ok) throw new Error('email-delivery-failed');
    };
  }
  if (!(resendKey || brevoKey) || !from) return;
  if (from.length > 254 || /[\r\n]/u.test(from) || !/@[^\s>]+(?:>|$)/u.test(from))
    throw new Error('invalid-mail-provider');
  if (resendKey && !/^re_[A-Za-z0-9_-]+$/u.test(resendKey)) throw new Error('invalid-mail-provider');
  if (brevoKey && (!/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/u.test(from) || !/^\S{1,512}$/u.test(brevoKey)))
    throw new Error('invalid-mail-provider');
  return async ({ email, code, purpose = 'signup' }) => {
    if (!/^\d{6}$/u.test(code) || !['signup','password-reset'].includes(purpose)) throw new Error('invalid-mail-content');
    const title = purpose === 'password-reset' ? '비밀번호 재설정' : '회원가입';
    const subject = `[스팟인모임] ${title} 인증번호`;
    const text = `인증번호는 ${code}입니다. 10분 안에 앱에 입력해 주세요. 직접 요청하지 않았다면 이 메일을 무시해 주세요.`;
    const response = brevoKey ? await fetcher('https://api.brevo.com/v3/smtp/email', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: { 'Content-Type': 'application/json', 'api-key': brevoKey },
      body: JSON.stringify({ sender: { name: '스팟인모임', email: from }, to: [{ email }], subject,
        textContent: text, htmlContent: `<p>${text}</p>` }),
    }) : await fetcher('https://api.resend.com/emails', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + resendKey },
      body: JSON.stringify({ from, to: [email], subject, text }),
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error('email-delivery-failed');
  };
}
