import nodemailer from 'nodemailer';

export interface MailConfig {
  host?: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
  from?: string;
}

export interface Mailer {
  configured: boolean;
  send(to: string, subject: string, text: string): Promise<'smtp' | 'log'>;
}

/**
 * 没配 SMTP 时把邮件内容写到日志里兜底（自托管场景，运维可以从容器日志取验证码）。
 */
export function createMailer(config: MailConfig): Mailer {
  if (!config.host) {
    return {
      configured: false,
      async send(to, subject, text) {
        console.log(`[mail:log] to=${to} subject=${subject}\n${text}`);
        return 'log';
      },
    };
  }

  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: config.user ? { user: config.user, pass: config.pass } : undefined,
  });

  return {
    configured: true,
    async send(to, subject, text) {
      await transporter.sendMail({
        from: config.from ?? config.user ?? 'no-reply@shiqu',
        to,
        subject,
        text,
      });
      return 'smtp';
    },
  };
}
