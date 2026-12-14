import assert from "node:assert/strict";
import fs from "node:fs";
import { once } from "node:events";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createAccountApi, createMemoryAccountStore } from "../lib/auth/account-api.ts";
import { spawnSync } from "node:child_process";

import { createEmailDelivery, deliverReportEmail, DeliveryError, emailTransportPlan, productionDeliveryReady, smtpExchange, smtpReplyComplete, type EmailMessage } from "../lib/auth/email-delivery.ts";
import { NextRequest } from "next/server";

const message: EmailMessage = { to: "student@example.test", purpose: "verify", code: "123456" };

test("email transport stays closed in production until http or smtp is configured", () => {
  assert.equal(productionDeliveryReady({ NODE_ENV: "production" }), false);
  assert.equal(emailTransportPlan({ NODE_ENV: "production" }).transport, "unconfigured");
  assert.equal(productionDeliveryReady({ NODE_ENV: "production", AUTH_DELIVERY_URL: "http://127.0.0.1:9/deliver" }), true);
  assert.equal(emailTransportPlan({
    NODE_ENV: "production",
    AUTH_EMAIL_TRANSPORT: "smtp",
    SMTP_HOST: "127.0.0.1",
    SMTP_PORT: "2525",
    SMTP_FROM: "vector@example.test",
  }).transport, "smtp");
  assert.equal(productionDeliveryReady({
    NODE_ENV: "production",
    AUTH_EMAIL_TRANSPORT: "smtp",
    SMTP_HOST: "smtp.mail.ru",
    SMTP_PORT: "465",
    SMTP_SECURE: "true",
    SMTP_FROM: "vector@example.test",
  }), false);
  assert.equal(productionDeliveryReady({
    NODE_ENV: "production",
    AUTH_EMAIL_TRANSPORT: "smtp",
    SMTP_HOST: "smtp.mail.ru",
    SMTP_PORT: "465",
    SMTP_SECURE: "true",
    SMTP_FROM: "vector@example.test",
    SMTP_USER: "vector@example.test",
    SMTP_PASSWORD: "app-password",
  }), true);
});

test("explicit file delivery cannot report codes or PDF mail sent in production", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "vector-production-mail-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const env = { NODE_ENV: "production", AUTH_EMAIL_TRANSPORT: "file", AUTH_EMAIL_FILE_DIR: directory };
  assert.equal(emailTransportPlan(env).transport, "unconfigured");
  assert.equal(emailTransportPlan({ ...env, NODE_ENV: "development", RAILWAY_ENVIRONMENT_NAME: "Production" }).transport, "unconfigured");
  await assert.rejects(() => createEmailDelivery(env).send(message), DeliveryError);
  await assert.rejects(() => deliverReportEmail(env, {
    ...message, purpose: "report",
    attachment: { filename: "vector-route.pdf", contentType: "application/pdf", bytes: Buffer.from("%PDF-test") },
  }), DeliveryError);
  assert.deepEqual(fs.readdirSync(directory), []);
});

test("http delivery retries and does not put the code into the error", async () => {
  let calls = 0;
  const delivery = createEmailDelivery({
    NODE_ENV: "production",
    AUTH_EMAIL_TRANSPORT: "http",
    AUTH_DELIVERY_URL: "http://127.0.0.1:9/deliver",
  }, async () => {
    calls += 1;
    if (calls < 3) return { ok: false, status: 503 };
    return { ok: true, status: 202 };
  });
  await delivery.send(message);
  assert.equal(calls, 3);
  await assert.rejects(
    () => createEmailDelivery({
      NODE_ENV: "production",
      AUTH_EMAIL_TRANSPORT: "http",
      AUTH_DELIVERY_URL: "http://127.0.0.1:9/deliver",
    }, async () => ({ ok: false, status: 400 })).send(message),
    (error: unknown) => error instanceof Error && error.message === "delivery_failed" && !error.message.includes(message.code)
  );
});

test("local file delivery writes only the code outside JSON responses", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "vector-mail-"));
  const store = createMemoryAccountStore();
  const seen: string[] = [];
  const api = createAccountApi({
    store,
    env: { NODE_ENV: "test", AUTH_REGISTRATION_ENABLED: "true", AUTH_CHALLENGE_SECRET: "pepper" },
    async deliver(email, purpose, code) {
      seen.push(code);
      await createEmailDelivery({ NODE_ENV: "test", AUTH_EMAIL_TRANSPORT: "file", AUTH_EMAIL_FILE_DIR: directory }).send({ to: email, purpose, code });
      throw new Error("mailbox unavailable");
    },
  });
  const response = await api.register(new NextRequest("http://127.0.0.1/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: message.to, password: "correct-horse-battery" }),
  }));
  const body = await response.json() as { status?: string; code?: string };
  assert.equal(response.status, 202);
  assert.equal(body.status, "accepted");
  assert.equal(body.code, undefined);
  assert.equal(seen.length, 1);
  const files = fs.readdirSync(directory);
  assert.equal(files.length, 1);
  assert.equal(fs.readFileSync(path.join(directory, files[0] ?? ""), "utf8"), seen[0]);
  assert.equal(JSON.stringify(body).includes(seen[0] ?? "missing"), false);
});

test("smtp dialogue sends the code without logging credentials", async () => {
  const sent: string[] = [];
  const replies = ["220 local\r\n", "250 hello\r\n", "235 ok\r\n", "250 from\r\n", "250 to\r\n", "354 go\r\n", "250 queued\r\n"];
  await smtpExchange({
    write: (chunk) => sent.push(chunk),
    read: async () => replies.shift() ?? "",
    close: () => undefined,
  }, {
    transport: "smtp",
    host: "127.0.0.1",
    port: 2525,
    from: "vector@example.test",
    user: "mailer",
    password: "local-only-secret",
    secure: false,
  }, message);
  const transcript = sent.join("");
  assert.match(transcript, /AUTH PLAIN /);
  assert.match(transcript, new RegExp(message.code));
  assert.equal(transcript.includes("local-only-secret"), false);
});

test("the isolated SMTP receiver gets a confirmation code, reset code and PDF over TCP", {timeout: 10000}, async () => {
  const inbox: string[] = [];
  const server = createServer(socket => {
    let buffer = "";
    let body: string[] | null = null;
    socket.setEncoding("utf8");
    socket.on("error", () => {});
    socket.write("220 vector.test\r\n");
    socket.on("data", chunk => {
      buffer += chunk;
      const lines = buffer.split("\r\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (body && line === ".") {
          inbox.push(body.join("\r\n"));
          body = null;
          socket.write("250 message received\r\n");
        } else if (body) {
          body.push(line);
        } else if (line.startsWith("EHLO ")) {
          socket.write("250-vector.test\r\n250 AUTH PLAIN\r\n");
        } else if (line.startsWith("AUTH PLAIN ")) {
          socket.write("235 authenticated\r\n");
        } else if (line.startsWith("MAIL FROM:") || line.startsWith("RCPT TO:")) {
          socket.write("250 accepted\r\n");
        } else if (line === "DATA") {
          body = [];
          socket.write("354 send message\r\n");
        } else if (line === "QUIT") {
          socket.end("221 done\r\n");
        } else {
          socket.write("500 unknown command\r\n");
        }
      }
    });
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const env = {
      NODE_ENV: "test", AUTH_EMAIL_TRANSPORT: "smtp", SMTP_HOST: "127.0.0.1",
      SMTP_PORT: String(address.port), SMTP_FROM: "vector@example.test",
      SMTP_USER: "local-test", SMTP_PASSWORD: "synthetic-password",
    };
    const delivery = createEmailDelivery(env);
    await delivery.send(message);
    await delivery.send({...message,purpose:"reset",code:"683291"});
    const pdf = Buffer.from("%PDF-1.4 synthetic test attachment");
    await deliverReportEmail(env,{...message,purpose:"report",code:"",attachment:{
      filename:"vector-route.pdf",contentType:"application/pdf",bytes:pdf,
    }});
    assert.equal(inbox.length,3);
    assert.match(inbox[0],/123456/);
    assert.match(inbox[1],/683291/);
    assert.ok(inbox[2].includes(pdf.toString("base64")));
  } finally {
    server.close();
    await once(server,"close");
  }
});

test("smtp reply is complete only on the final line", () => {
  assert.equal(smtpReplyComplete("250-smtp.mail.ru\r\n"), false);
  assert.equal(smtpReplyComplete("250-smtp.mail.ru\r\n250 AUTH PLAIN\r\n"), true);
  assert.equal(smtpReplyComplete("220 ready\r\n"), true);
});

test("smtp classifies auth and recipient failures without exposing the password", async () => {
  const plan = {
    transport: "smtp" as const,
    host: "smtp.mail.ru",
    port: 465,
    from: "vector@example.test",
    user: "mailer",
    password: "local-only-secret",
    secure: true,
  };
  await assert.rejects(
    () => smtpExchange({ write: () => undefined, read: async () => "535 denied\r\n", close: () => undefined }, plan, message),
    (error: unknown) => error instanceof DeliveryError && error.category === "auth" && !String(error).includes("local-only-secret")
  );
  const replies = ["220 local\r\n", "250 hello\r\n", "235 ok\r\n", "250 from\r\n", "550 unknown\r\n"];
  await assert.rejects(
    () => smtpExchange({
      write: () => undefined,
      read: async () => replies.shift() ?? "",
      close: () => undefined,
    }, plan, message),
    (error: unknown) => error instanceof DeliveryError && error.category === "recipient"
  );
});

test("smtp report attachment keeps the pdf and does not print the password", async () => {
  const pdf = Buffer.from("%PDF-1.4 report");
  const sent: string[] = [];
  const replies = ["220 local\r\n", "250 hello\r\n", "235 ok\r\n", "250 from\r\n", "250 to\r\n", "354 go\r\n", "250 queued\r\n"];
  await smtpExchange({
    write: (chunk) => sent.push(chunk),
    read: async () => replies.shift() ?? "",
    close: () => undefined,
  }, {
    transport: "smtp",
    host: "127.0.0.1",
    port: 2525,
    from: "vector@example.test",
    user: "mailer",
    password: "local-only-secret",
    secure: false,
  }, {
    to: "student@example.test",
    purpose: "report",
    code: "",
    subject: "Вектор — индивидуальный маршрут",
    text: "Во вложении маршрут.",
    attachment: { filename: "vector-route.pdf", contentType: "application/pdf", bytes: pdf },
  });
  const transcript = sent.join("");
  assert.match(transcript, /Content-Disposition: attachment; filename="vector-route.pdf"/);
  assert.match(transcript, new RegExp(pdf.toString("base64").slice(0, 24)));
  assert.equal(transcript.includes("local-only-secret"), false);
  assert.equal(transcript.includes("student@example.test\r\n\r\n"), false);
});

test("file transport stores a report pdf without sending smtp", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "vector-report-"));
  const pdf = Buffer.from("%PDF-1.4 local-report");
  await deliverReportEmail({
    NODE_ENV: "test",
    AUTH_EMAIL_TRANSPORT: "file",
    AUTH_EMAIL_FILE_DIR: directory,
  }, {
    to: "student@example.test",
    purpose: "report",
    code: "",
    text: "Во вложении маршрут.",
    attachment: { filename: "vector-route.pdf", contentType: "application/pdf", bytes: pdf },
  });
  const files = fs.readdirSync(directory);
  assert.equal(files.length, 1);
  assert.equal(fs.readFileSync(path.join(directory, files[0] ?? "")).equals(pdf), true);
  assert.equal(files[0]?.includes("student@example.test"), false);
});

test("smtp test command does not connect or print the password", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "vector-smtp-"));
  const envFile = path.join(directory, "smtp.env");
  fs.writeFileSync(envFile, [
    "AUTH_EMAIL_TRANSPORT=smtp",
    "SMTP_HOST=smtp.mail.ru",
    "SMTP_PORT=465",
    "SMTP_SECURE=true",
    "SMTP_USER=vector@mail.ru",
    "SMTP_FROM=vector@mail.ru",
    "SMTP_PASSWORD=super-secret-value",
    "SMTP_TEST_TO=student@example.test",
    "",
  ].join("\n"));
  const result = spawnSync(process.execPath, [
    "--experimental-strip-types",
    "scripts/smtp-mailru-test.mjs",
    "--env-file",
    envFile,
  ], { cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), encoding: "utf8" });
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  assert.equal(result.status, 0);
  assert.match(output, /не отправлялось/);
  assert.equal(output.includes("super-secret-value"), false);
});


test("external SMTP without TLS fails closed before any network or AUTH operation", async()=>{
  const {checkSmtpConnectivity,deliverSmtpOnce}=await import("../lib/auth/email-delivery.ts");
  const env={NODE_ENV:"production",AUTH_EMAIL_TRANSPORT:"smtp",SMTP_HOST:"smtp.mail.ru",SMTP_PORT:"587",SMTP_SECURE:"false",SMTP_FROM:"vector_codes@mail.ru",SMTP_USER:"mailer",SMTP_PASSWORD:"synthetic-secret"};
  assert.equal(productionDeliveryReady(env),false);
  let connected=false;
  const result=await checkSmtpConnectivity(env,async()=>{connected=true;throw Error("must not connect");});
  assert.equal(result.status,"failed");assert.equal(result.code,"tls");assert.equal(connected,false);
  const plan=emailTransportPlan(env);assert.equal(plan.transport,"smtp");
  if(plan.transport==="smtp")await assert.rejects(()=>deliverSmtpOnce(plan,message),(e:unknown)=>e instanceof DeliveryError&&e.category==="tls");
});
test("SMTP probe checks greeting and TLS-protected authentication without sending email",async()=>{
  const {checkSmtpConnectivity}=await import("../lib/auth/email-delivery.ts");
  const sent:string[]=[];let closed=false;
  const env={NODE_ENV:"production",AUTH_EMAIL_TRANSPORT:"smtp",SMTP_HOST:"smtp.mail.ru",SMTP_PORT:"465",SMTP_SECURE:"true",SMTP_FROM:"vector_codes@mail.ru",SMTP_USER:"mailer",SMTP_PASSWORD:"synthetic-secret"};
  const replies=["220 ready\r\n","250 hello\r\n","235 ok\r\n"];
  const result=await checkSmtpConnectivity(env,async()=>({write:s=>sent.push(s),read:async()=>replies.shift()??"",close:()=>{closed=true;}}));
  assert.equal(result.status,"ok");assert.equal(result.authenticated,true);assert.equal(result.senderMatchesExpected,true);assert.equal(closed,true);
  assert.equal(sent.length,3);assert.match(sent[0],/^EHLO /);assert.match(sent[1],/^AUTH PLAIN /);assert.equal(sent[2],"QUIT\r\n");
  assert.equal(sent.some(x=>/^(MAIL FROM|RCPT TO|DATA)/.test(x)),false);assert.equal(JSON.stringify(result).includes("synthetic-secret"),false);
});
