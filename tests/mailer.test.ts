import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type MailMessage, sendMail } from "@/lib/mailer";

const message: MailMessage = {
  to: "sahil@stacx24.com",
  subject: "Your Earned Leave (EL) request was approved",
  text: "Hi Sahil",
  html: "<p>Hi Sahil</p>",
};

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("MAIL_TRANSPORT", "");
  vi.stubEnv("RESEND_API_KEY", "");
  vi.stubEnv("MAIL_FROM", "");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fetchMock.mockReset();
});

describe("sendMail", () => {
  it("logs instead of sending when MAIL_TRANSPORT is unset", async () => {
    delete process.env.MAIL_TRANSPORT;
    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    await sendMail(message);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledOnce();
    const logged = String(info.mock.calls[0]?.[0]);
    expect(logged).toContain("sahil@stacx24.com");
    expect(logged).toContain("Your Earned Leave (EL) request was approved");
  });

  it("treats an empty MAIL_TRANSPORT as log", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    await sendMail(message);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("posts once to Resend when MAIL_TRANSPORT=resend", async () => {
    vi.stubEnv("MAIL_TRANSPORT", "resend");
    vi.stubEnv("RESEND_API_KEY", "test");
    vi.stubEnv("MAIL_FROM", "Stacx24 Leave <leave@send.stacx24.com>");
    fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));

    await sendMail(message);

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer test");
    expect(JSON.parse(String(init.body))).toEqual({
      from: "Stacx24 Leave <leave@send.stacx24.com>",
      to: ["sahil@stacx24.com"],
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
  });

  it("throws with the status when the provider answers non-2xx", async () => {
    vi.stubEnv("MAIL_TRANSPORT", "resend");
    vi.stubEnv("RESEND_API_KEY", "test");
    vi.stubEnv("MAIL_FROM", "leave@send.stacx24.com");
    fetchMock.mockResolvedValue(new Response("invalid key", { status: 401 }));

    await expect(sendMail(message)).rejects.toThrow(/401/);
  });

  it("throws before fetching when the key is missing", async () => {
    vi.stubEnv("MAIL_TRANSPORT", "resend");
    vi.stubEnv("MAIL_FROM", "leave@send.stacx24.com");

    await expect(sendMail(message)).rejects.toThrow(/RESEND_API_KEY/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("throws before fetching when the sender is missing", async () => {
    vi.stubEnv("MAIL_TRANSPORT", "resend");
    vi.stubEnv("RESEND_API_KEY", "test");

    await expect(sendMail(message)).rejects.toThrow(/MAIL_FROM/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses an unknown transport", async () => {
    vi.stubEnv("MAIL_TRANSPORT", "smtp");
    await expect(sendMail(message)).rejects.toThrow(/smtp/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
