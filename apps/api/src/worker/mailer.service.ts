import { Injectable } from '@nestjs/common';
import { createTransport, type Transporter } from 'nodemailer';
import { env } from '../config/env';

/**
 * SMTP sender. Locally this is Mailpit (http://localhost:8025); in production an email
 * provider (SES, Postmark…). EMAIL_FAILURE_RATE injects failures to demonstrate retries.
 */
@Injectable()
export class MailerService {
  private readonly transport: Transporter = createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: false,
  });

  async send(mail: { to: string; subject: string; text: string; html: string; messageId: string }): Promise<void> {
    if (Math.random() < env.EMAIL_FAILURE_RATE) {
      throw new Error('Simulated SMTP failure (EMAIL_FAILURE_RATE)');
    }
    await this.transport.sendMail({
      from: env.MAIL_FROM,
      to: mail.to,
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
      // Stable per outbox event, so a duplicate delivery can be recognised downstream.
      messageId: `<${mail.messageId}@fena.local>`,
    });
  }
}
