import nodemailer from "nodemailer";
import type { SmtpConfig } from "./config.js";

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

export function mailConfigured(
  smtp: SmtpConfig | undefined,
  publicUrl: string | undefined,
  password: string | undefined,
): boolean {
  return Boolean(smtp && publicUrl && (!smtp.user || password?.trim()));
}

export function createSmtpMailer(
  smtp: SmtpConfig,
  password: string | undefined,
): Mailer {
  const transport = nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    requireTLS: !smtp.secure && smtp.requireTls !== false,
    ...(smtp.user && password
      ? { auth: { user: smtp.user, pass: password } }
      : {}),
  });
  return {
    async send(message) {
      await transport.sendMail({
        from: smtp.from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        ...(message.html ? { html: message.html } : {}),
      });
    },
  };
}
