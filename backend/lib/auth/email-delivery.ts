import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import tls from "node:tls";
import { isProductionRuntime } from "../runtime-environment.ts";

export type EmailPurpose = "verify" | "reset" | "login" | "report";

export type EmailAttachment = {
  filename: string;
  contentType: string;
  bytes: Uint8Array;
};

export type EmailMessage = {
  to: string;
  purpose: EmailPurpose;
  code: string;
  subject?: string;
  text?: string;
  attachment?: EmailAttachment;
};

export type EmailPlan =
  | { transport: "http"; url: string; token: string | null }
  | { transport: "smtp"; host: string; port: number; from: string; user: string | null; password: string | null; secure: boolean }
  | { transport: "file"; directory: string }
  | { transport: "unconfigured"; reason: string };

export type DeliveryCategory = "auth" | "tls" | "connection" | "limit" | "recipient" | "protocol" | "unconfigured";

export class DeliveryError extends Error {
  retryable: boolean;
  category: DeliveryCategory;

  constructor(retryable: boolean, category: DeliveryCategory = "protocol") {
    super("delivery_failed");
    this.name = "DeliveryError";
    this.retryable = retryable;
    this.category = category;
  }
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number }>;

export function emailTransportPlan(env: NodeJS.ProcessEnv): EmailPlan {
  const requested = (env.AUTH_EMAIL_TRANSPORT ?? "").trim().toLowerCase();
  const url = (env.AUTH_DELIVERY_URL ?? "").trim();
  const smtpHost = (env.SMTP_HOST ?? "").trim();
  if (requested === "http" || (!requested && url)) {
    if (!url) return { transport: "unconfigured", reason: "AUTH_DELIVERY_URL is required for http delivery" };
    return { transport: "http", url, token: (env.AUTH_DELIVERY_TOKEN ?? "").trim() || null };
  }
  if (requested === "smtp" || (!requested && smtpHost)) {
    const port = Number(env.SMTP_PORT ?? (env.SMTP_SECURE === "true" ? 465 : 587));
    const from = (env.SMTP_FROM ?? "").trim();
    if (!smtpHost || !from || !Number.isInteger(port) || port <= 0) {
      return { transport: "unconfigured", reason: "SMTP_HOST, SMTP_PORT and SMTP_FROM are required" };
    }
    return {
      transport: "smtp",
      host: smtpHost,
      port,
      from,
      user: (env.SMTP_USER ?? "").trim() || null,
      password: env.SMTP_PASSWORD ?? null,
      secure: env.SMTP_SECURE === "true",
    };
  }
  if (!isProductionRuntime(env) && (requested === "file" || !requested)) {
    return { transport: "file", directory: (env.AUTH_EMAIL_FILE_DIR ?? "").trim() || path.join(process.cwd(), ".auth-dev-outbox") };
  }
  return { transport: "unconfigured", reason: "email transport is not configured" };
}

function isLoopbackSmtp(host: string) {
  return host === "127.0.0.1" || host === "::1" || host === "localhost";
}
function assertSmtpSecurity(plan: Extract<EmailPlan, { transport: "smtp" }>) {
  if (!plan.secure && !isLoopbackSmtp(plan.host)) throw new DeliveryError(false, "tls");
}
function assertEnvelopeAddress(address: string) {
  if (!/^[^\s<>\r\n@]+@[^\s<>\r\n@]+$/.test(address)) throw new DeliveryError(false, "protocol");
}
export function productionDeliveryReady(env: NodeJS.ProcessEnv) {
  const plan = emailTransportPlan(env);
  if (plan.transport === "http") return true;
  if (plan.transport === "smtp") return Boolean(plan.user && plan.password && plan.secure);
  return false;
}

async function wait(ms: number) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export async function sendWithRetry(send: () => Promise<void>, attempts = 3, delayMs = 200) {
  let last: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await send();
      return;
    } catch (error) {
      last = error;
      const retryable = error instanceof DeliveryError ? error.retryable : true;
      if (!retryable || attempt === attempts) break;
      await wait(delayMs * attempt);
    }
  }
  if (last instanceof DeliveryError) throw last;
  throw new DeliveryError(false);
}

function fileName(message: EmailMessage) {
  const name = createHash("sha256").update(`${message.purpose}:${message.to}`).digest("hex").slice(0, 16);
  return `${message.purpose}-${name}.txt`;
}

async function sendHttp(plan: Extract<EmailPlan, { transport: "http" }>, message: EmailMessage, fetchImpl: FetchLike) {
  try {
    const response = await fetchImpl(plan.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(plan.token ? { authorization: `Bearer ${plan.token}` } : {}),
      },
      body: JSON.stringify({ email: message.to, purpose: message.purpose, code: message.code }),
    });
    if (response.ok) return;
    throw new DeliveryError(response.status === 429 || response.status >= 500);
  } catch (error) {
    if (error instanceof DeliveryError) throw error;
    throw new DeliveryError(true);
  }
}

function sendFile(plan: Extract<EmailPlan, { transport: "file" }>, message: EmailMessage) {
  mkdirSync(plan.directory, { recursive: true });
  writeFileSync(path.join(plan.directory, fileName(message)), message.code, { mode: 0o600 });
}

function safeAttachmentName(filename: string) {
  return /^Вектор_маршрут(?:_класс(?:[1-9]|10|11))?_\d{4}-\d{2}-\d{2}\.pdf$/.test(filename) ? filename : "vector-route.pdf";
}

function wrapBase64(bytes: Uint8Array) {
  const raw = Buffer.from(bytes).toString("base64");
  return raw.replace(/.{1,76}/g, (line) => `${line}\r\n`).trimEnd();
}

export function reportDataPayload(message: EmailMessage) {
  const attachment = message.attachment;
  if (!attachment) return null;
  const boundary = `vector_${createHash("sha256").update(attachment.bytes).digest("hex").slice(0, 16)}`;
  const text = (message.text ?? "").replace(/\r?\n/g, "\r\n").replace(/^\./gm, "..");
  const filename = safeAttachmentName(attachment.filename);
  return [
    `MIME-Version: 1.0`,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    ``,
    `--${boundary}`,
    `Content-Type: text/plain; charset=utf-8`,
    `Content-Transfer-Encoding: 8bit`,
    ``,
    text,
    `--${boundary}`,
    `Content-Type: application/pdf`,
    `Content-Disposition: attachment; filename="vector-route.pdf"${filename!=="vector-route.pdf"?`; filename*=UTF-8\x27\x27${encodeURIComponent(filename)}`:""}`,
    `Content-Transfer-Encoding: base64`,
    ``,
    wrapBase64(attachment.bytes),
    `--${boundary}--`,
  ].join("\r\n");
}

function sendReportFile(plan: Extract<EmailPlan, { transport: "file" }>, message: EmailMessage) {
  if (!message.attachment) throw new DeliveryError(false, "protocol");
  mkdirSync(plan.directory, { recursive: true });
  const stamp = `${Date.now()}-${randomBytes(4).toString("hex")}`;
  const name = fileName(message).replace(/\.txt$/, `-${stamp}.pdf`);
  writeFileSync(path.join(plan.directory, name), message.attachment.bytes, { mode: 0o600 });
}

type SmtpSocket = {
  write: (chunk: string) => void;
  read: () => Promise<string>;
  close: () => void;
};

/** An SMTP reply is complete when its last line is `123 text`, not a `123-` continuation. */
export function smtpReplyComplete(buffer: string) {
  if (!buffer.endsWith("\n")) return false;
  const lines = buffer.split(/\r?\n/).filter((line) => line.length > 0);
  return /^\d{3} /.test(lines.at(-1) ?? "");
}

function networkCategory(error: unknown): DeliveryCategory {
  const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
  if (code.includes("CERT") || code === "EPROTO" || code.startsWith("ERR_TLS")) return "tls";
  return "connection";
}

async function readSmtp(socket: net.Socket | tls.TLSSocket) {
  let buffer = "";
  return await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      socket.destroy();
      reject(new DeliveryError(true, "connection"));
    }, 20_000);
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      if (buffer.length > 65536) { cleanup(); socket.destroy(); reject(new DeliveryError(false, "protocol")); return; }
      if (!smtpReplyComplete(buffer)) return;
      cleanup();
      resolve(buffer);
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error instanceof DeliveryError ? error : new DeliveryError(true, networkCategory(error)));
    };
    const onClose = () => { cleanup(); reject(new DeliveryError(true, "connection")); };
    const cleanup = () => {
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
    };
    socket.on("data", onData);
    socket.on("error", onError);
    socket.once("close", onClose);
    if(socket.destroyed) onClose();
  });
}

function replyCategory(line: string, stage: "auth" | "rcpt" | "other"): DeliveryCategory {
  const code = Number(line.slice(0, 3));
  if (stage === "auth" || code === 530 || code === 534 || code === 535) return "auth";
  if (stage === "rcpt" && code >= 500) return "recipient";
  if (code === 421 || code === 450 || code === 451 || code === 452) return "limit";
  return "protocol";
}

function headerValue(value: string) {
  if (/^[\x20-\x7E]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

async function smtpHandshake(socket: SmtpSocket, plan: Extract<EmailPlan, { transport: "smtp" }>) {
  assertSmtpSecurity(plan);
  const expect = async (ok: (line: string) => boolean, stage: "auth" | "rcpt" | "other" = "other") => {
    const line = await socket.read();
    if (!ok(line)) throw new DeliveryError(line.startsWith("4"), replyCategory(line, stage));
    return line;
  };
  await expect((line) => line.startsWith("220"));
  socket.write("EHLO vector.local\r\n");
  await expect((line) => line.startsWith("250"));
  if (plan.user) {
    if (!plan.password) throw new DeliveryError(false, "auth");
    const token = Buffer.from(`\u0000${plan.user}\u0000${plan.password}`).toString("base64");
    socket.write(`AUTH PLAIN ${token}\r\n`);
    await expect((line) => line.startsWith("235"), "auth");
  } else if (!isLoopbackSmtp(plan.host)) {
    throw new DeliveryError(false, "auth");
  }
  return expect;
}

// Probe exercises greeting, EHLO and TLS-protected AUTH only. No envelope or message.
export async function smtpProbeExchange(socket:SmtpSocket, plan:Extract<EmailPlan,{transport:"smtp"}>) {
  await smtpHandshake(socket,plan);
  socket.write("QUIT\r\n");
  return {authenticated:Boolean(plan.user && plan.password)};
}

export async function smtpExchange(socket: SmtpSocket, plan: Extract<EmailPlan, { transport: "smtp" }>, message: EmailMessage) {
  assertEnvelopeAddress(plan.from);
  assertEnvelopeAddress(message.to);
  const expect=await smtpHandshake(socket,plan);
  socket.write(`MAIL FROM:<${plan.from}>\r\n`);
  await expect((line) => line.startsWith("250"));
  socket.write(`RCPT TO:<${message.to}>\r\n`);
  await expect((line) => line.startsWith("250"), "rcpt");
  socket.write("DATA\r\n");
  await expect((line) => line.startsWith("354"));
  const subject = message.subject ?? (
    message.purpose === "reset" ? "Код для нового пароля"
      : message.purpose === "login" ? "Код для входа"
        : message.purpose === "report" ? "Вектор — индивидуальный маршрут"
          : "Код подтверждения"
  );
  const reportBody = reportDataPayload(message);
  const text = (message.text ?? message.code).replace(/\r?\n/g, "\r\n").replace(/^\./gm, "..");
  const payload = reportBody ?? `Content-Type: text/plain; charset=utf-8\r\n\r\n${text}`;
  socket.write(`Subject: ${headerValue(subject)}\r\n${payload}\r\n.\r\n`);
  await expect((line) => line.startsWith("250"));
  socket.write("QUIT\r\n");
}

export async function deliverSmtpOnce(plan: Extract<EmailPlan, { transport: "smtp" }>, message: EmailMessage) {
  const socket = await openSmtp(plan);
  try {
    await smtpExchange(socket, plan, message);
  } finally {
    socket.close();
  }
}

async function openSmtp(plan: Extract<EmailPlan, { transport: "smtp" }>): Promise<SmtpSocket> {
  assertSmtpSecurity(plan);
  const socket = plan.secure
    ? tls.connect({ host: plan.host, port: plan.port, servername: plan.host })
    : net.connect({ host: plan.host, port: plan.port });
  // Retain a socket error listener between protocol reads; failures are still
  // propagated by the current read or write, and never crash the process.
  let connectionFailure: DeliveryError | null = null;
  socket.on("error", (error:Error) => { connectionFailure = new DeliveryError(true,networkCategory(error)); });
  await new Promise<void>((resolve, reject) => {
    const ready = plan.secure ? "secureConnect" : "connect";
    const cleanup=()=>{clearTimeout(timer);socket.off(ready,onReady);socket.off("error",onError);socket.off("close",onClose);};
    const onReady = () => { cleanup(); resolve(); };
    const onError = (error: Error) => { cleanup(); socket.destroy(); reject(error instanceof DeliveryError ? error : new DeliveryError(true, networkCategory(error))); };
    const onClose=()=>{cleanup();reject(new DeliveryError(true,"connection"));};
    const timer=setTimeout(()=>{cleanup();socket.destroy();reject(new DeliveryError(true,"connection"));},8000);
    socket.once(ready, onReady);
    socket.once("error", onError);
    socket.once("close",onClose);
  });
  return {
    write: (chunk) => { if(connectionFailure||socket.destroyed)throw connectionFailure??new DeliveryError(true,"connection"); socket.write(chunk); },
    read: () => connectionFailure ? Promise.reject(connectionFailure) : readSmtp(socket),
    close: () => socket.destroy(),
  };
}

export async function deliverReportEmail(env: NodeJS.ProcessEnv, message: EmailMessage) {
  if (!message.attachment || message.purpose !== "report") throw new DeliveryError(false, "protocol");
  const plan = emailTransportPlan(env);
  if (plan.transport === "file") {
    sendReportFile(plan, message);
    return;
  }
  if (plan.transport === "smtp") {
    await deliverSmtpOnce(plan, message);
    return;
  }
  throw new DeliveryError(false, "unconfigured");
}

export function createEmailDelivery(env: NodeJS.ProcessEnv, fetchImpl: FetchLike = fetch) {
  const plan = emailTransportPlan(env);
  return {
    plan,
    async send(message: EmailMessage) {
      if (message.attachment) throw new DeliveryError(false, "protocol");
      if (plan.transport === "unconfigured") throw new DeliveryError(false);
      await sendWithRetry(async () => {
        if (plan.transport === "http") await sendHttp(plan, message, fetchImpl);
        else if (plan.transport === "file") sendFile(plan, message);
        else if (plan.transport === "smtp") {
          const socket = await openSmtp(plan);
          try {
            await smtpExchange(socket, plan, message);
          } finally {
            socket.close();
          }
        }
      });
    },
  };
}

export type SmtpProbeResult={status:"not_run"|"pending"|"ok"|"failed"|"not_configured"|"unsupported_transport"; checkedAt?:string; durationMs?:number; transport?:EmailPlan["transport"]; secure?:boolean; port?:number; credentialsConfigured?:boolean; senderMatchesExpected?:boolean; authenticated?:boolean; code?:DeliveryCategory};
type SmtpPlan=Extract<EmailPlan,{transport:"smtp"}>;
export async function checkSmtpConnectivity(env:NodeJS.ProcessEnv, connect:(plan:SmtpPlan)=>Promise<SmtpSocket>=openSmtp):Promise<SmtpProbeResult>{
  const start=Date.now();const plan=emailTransportPlan(env);
  const base={transport:plan.transport,checkedAt:new Date(start).toISOString()};
  if(plan.transport==="unconfigured")return {...base,status:"not_configured"};
  if(plan.transport!=="smtp")return {...base,status:"unsupported_transport"};
  const safe={...base,secure:plan.secure,port:plan.port,credentialsConfigured:Boolean(plan.user&&plan.password),senderMatchesExpected:plan.from.toLowerCase()==="vector_codes@mail.ru"};
  let socket:SmtpSocket|undefined;
  try{
    // Never use credentials over a plaintext external connection.
    assertSmtpSecurity(plan);
    if(!plan.secure)throw new DeliveryError(false,"tls");
    if(!plan.user||!plan.password)throw new DeliveryError(false,"auth");
    socket=await connect(plan);
    const result=await smtpProbeExchange(socket,plan);
    return {...safe,status:"ok",authenticated:result.authenticated,durationMs:Date.now()-start};
  }catch(error){return {...safe,status:"failed",code:error instanceof DeliveryError?error.category:networkCategory(error),durationMs:Date.now()-start};}
  finally{socket?.close();}
}
const smtpProbeState=globalThis as typeof globalThis & {vectorSmtpProbe?:SmtpProbeResult};
export function startSmtpProbeOnce(env:NodeJS.ProcessEnv=process.env){
  if(env.NODE_ENV!=="production"||!env.RAILWAY_ENVIRONMENT_ID||smtpProbeState.vectorSmtpProbe)return;
  smtpProbeState.vectorSmtpProbe={status:"pending"};
  void checkSmtpConnectivity(env).then(result=>{smtpProbeState.vectorSmtpProbe=result;}).catch(()=>{smtpProbeState.vectorSmtpProbe={status:"failed",code:"connection"};});
}
export function smtpProbeStatus():SmtpProbeResult{return smtpProbeState.vectorSmtpProbe??{status:"not_run"};}
