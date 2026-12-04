export type MailLanguage = 'zh' | 'en';

export type MailCodeKind = 'reset' | 'password' | 'email_old' | 'email_new' | 'private';

export function requestLanguage(request: { headers: Record<string, unknown> }): MailLanguage {
  const raw = request.headers['x-shiqu-language'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value === 'en' ? 'en' : 'zh';
}

export function codeMail(
  language: MailLanguage,
  kind: MailCodeKind,
  code: string,
  email = '',
): { subject: string; text: string } {
  if (language === 'en') {
    switch (kind) {
      case 'reset':
        return {
          subject: 'Shiqu: reset your password',
          text: `Your password reset code is ${code}. It is valid for 10 minutes.\nIf you didn't request this, you can ignore this email.`,
        };
      case 'password':
        return {
          subject: 'Shiqu: password change code',
          text: `Your password change code is ${code}. It is valid for 10 minutes.\nIf you didn't request this, you can ignore this email.`,
        };
      case 'email_old':
        return {
          subject: 'Shiqu: confirm your current email',
          text: `Your code is ${code}. It is valid for 10 minutes.\nUse it to confirm that ${email} is your current email.\nIf you didn't request this, you can ignore this email.`,
        };
      case 'email_new':
        return {
          subject: 'Shiqu: confirm your new email',
          text: `Your code is ${code}. It is valid for 10 minutes.\nUse it to confirm changing your sign-in email to ${email}.\nIf you didn't request this, you can ignore this email.`,
        };
      case 'private':
        return {
          subject: 'Shiqu: private folder password',
          text: `Your code is ${code}. It is valid for 10 minutes.\nUse it to set, change, or remove the short password for your Private folder. If you didn't request this, you can ignore this email.`,
        };
    }
  }

  switch (kind) {
    case 'reset':
      return {
        subject: '石渠：重置登录密码',
        text: `你的重置密码验证码是 ${code}，10 分钟内有效。\n如果不是你本人操作，请忽略这封邮件。`,
      };
    case 'password':
      return {
        subject: '石渠：修改登录密码验证码',
        text: `你的验证码是 ${code}，10 分钟内有效。\n如果不是你本人操作，请忽略这封邮件。`,
      };
    case 'email_old':
      return {
        subject: '石渠：修改登录邮箱（确认原邮箱）',
        text: `你的验证码是 ${code}，10 分钟内有效。\n用于确认原邮箱 ${email} 是你本人。\n如果不是你本人操作，请忽略这封邮件。`,
      };
    case 'email_new':
      return {
        subject: '石渠：修改登录邮箱（确认新邮箱）',
        text: `你的验证码是 ${code}，10 分钟内有效。\n用于确认把登录邮箱改成 ${email}。\n如果不是你本人操作，请忽略这封邮件。`,
      };
    case 'private':
      return {
        subject: '石渠：设置私密文件夹密码',
        text: `你的验证码是 ${code}，10 分钟内有效。\n验证码用于设置、修改或移除私密文件夹短密码。如果不是你本人操作，请忽略这封邮件。`,
      };
  }
}
