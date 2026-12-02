export interface Recipient {
  name?: string;
  email?: string;
}

export interface Attachment {
  /** 在此封信內的索引，另存時用來取出內容 */
  index: number;
  fileName: string;
  size: number;
  mimeType?: string;
  risky: boolean;
  /** 被判定為高風險的原因（給使用者看的說明） */
  riskReason?: string;
  isInline: boolean;
  contentId?: string;
  /** 附件本身是一封 .msg（內嵌信件） */
  isEmbeddedMessage: boolean;
  // content 於另存時才取出，避免常駐記憶體
}

export interface ParsedMail {
  subject: string;
  sender: { name?: string; email?: string };
  to: Recipient[];
  cc: Recipient[];
  bcc: Recipient[];
  /** ISO 8601，無法解析則為 undefined */
  date?: string;
  bodyText: string;
  /** 原始（未清理）HTML 內文；顯示前必須經過 sanitizeHtml */
  bodyHtmlRaw?: string;
  attachments: Attachment[];
  /** 解析過程中的非致命警告（例如編碼猜測） */
  warnings: string[];
}

export class MsgParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MsgParseError';
  }
}
