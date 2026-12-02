import { AttemptClient } from './attempt-client.js'

// SPEC-020 教学助手客户端：只读问答，不落库。
export class AssistantClient extends AttemptClient {
  async ask(courseId, question, studentId = null, range = null, labContext = null, signal = undefined) {
    const session = await this.verifySession({ signal })
    const payload = studentId ? { question, student_id: studentId } : { question }
    if (range) {
      payload.from = range.from
      payload.to = range.to
    }
    if(labContext)payload.lab_context=labContext
    return (await this.request(`/courses/${courseId}/assistant/ask`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrf_token },
      body: JSON.stringify(payload),
    })).data
  }
}
