import { describe, expect, it } from "vitest"
import { parseResumeProtocol, resumeProtocol, socketProtocol } from "./Protocol.ts"

describe("resume protocol", () => {
  const resume = { participantId: "3f1c9a2e-5b7d-4e8f-9a0b-1c2d3e4f5a6b", token: "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d" }

  it("reads the resume entry from a Sec-WebSocket-Protocol header", () => {
    expect(parseResumeProtocol(`${socketProtocol}, ${resumeProtocol(resume)}`)).toEqual(resume)
  })

  it("finds no resume entry in a first connection", () => {
    expect(parseResumeProtocol(socketProtocol)).toBeNull()
    expect(parseResumeProtocol(null)).toBeNull()
  })

  it("rejects a malformed entry", () => {
    expect(parseResumeProtocol("resume.only-an-id")).toBeNull()
    expect(parseResumeProtocol("resume.a.b.c")).toBeNull()
  })
})
