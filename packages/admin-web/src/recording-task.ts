import type { Locale } from './i18n.js';

export type RecordingTaskOptions = { mode: 'download' | 'metadata' | 'recordings'; locale: Locale; recordingId?: string; serverName?: string };
export function recordingVerificationTask({ locale, serverName }: { locale: Locale; serverName: string }): string {
  const query = 'voicecan.recordings.search({"status":"synced","limit":1})';
  return locale === 'en'
    ? `Test the ${serverName} MCP connection by calling ${query}. A successful response, including an empty result, confirms the connection. If the tool is unavailable or the call fails, report the reason. Report only the test outcome. Do not request download links or read audio.`
    : `请测试 ${serverName} 这份 MCP 连接，调用 ${query}。调用成功就表示连接可用，即使返回空列表。若工具不可用或调用失败，请说明原因。只报告测试结果，不申请下载链接或读取音频。`;
}

/** Instructions contain resource IDs only, never credentials or temporary download URLs. */
export function recordingTask({ mode, locale, recordingId, serverName }: RecordingTaskOptions): string {
  if (locale === 'en') {
    if (mode === 'download') return 'Work with the recordings in my current folder. No connection to the device platform is needed. List the local audio so I can choose a file, then check the format, decoder, and transcription tools. A .bin extension does not indicate corruption and does not make the file a WAV. If a tool is missing, explain what is missing and how to proceed. Prefer installed local tools. Ask me before uploading audio to an external transcription service. After transcription, summarize the topic, main points, and action items with timestamps. If you cannot identify reliable speech, distinguish recording quality from tool limitations and say that you cannot summarize it. Do not invent course or meeting content. Cite textbooks and handouts as separate sources.';
    const source = serverName ? `Use the ${serverName} MCP connection.` : 'Use the authorized Voicecan recordings MCP connection.';
    if (mode === 'metadata') return `${source} Only query the device and recording lists. Do not request download links or claim that you accessed audio or produced a summary. If I ask for a summary, ask me to choose “Read and process recordings” in the platform and grant access.`;
    const selection = recordingId
      ? `Confirm recording ${JSON.stringify(recordingId)} with voicecan.recordings.get and process only this file. Use voicecan.recordings.create_download_link for this recording ID to read its audio.`
      : 'List synced recordings by device and date, then wait for me to choose one.';
    return [
      `${source} ${selection}`,
      'Check the format and decoding tools. Stream from a temporary link, verify size and SHA-256, then revoke the link. Keep links and credentials private. For an unknown format, inspect the file header using the documented LC3 workflow. Stop if decoding fails.',
      'Prefer local transcription and ask me before uploading audio elsewhere. Summarize the topic, key points and explicit action items with timestamps. If speech is unreliable, say what could not be understood. Save the source ID, transcript and summary in the current folder.',
    ].join('\n');
  }
  if(mode==='download') return '请处理我放在当前工作目录中的录音文件，不需要连接设备平台。先列出本地音频让我选择；检查格式、解码器和转写工具。bin 扩展名不代表文件损坏，也不能直接当作 WAV。若缺少工具，明确告诉我缺什么、下一步怎么做；不要只重复“需要转写”。优先用已安装的本地工具；上传到外部转写服务前先征得我同意。转写后按时间戳总结主题、要点与待办；本机转写没有可靠语音时，区分录音质量与识别工具问题，明确说明无法总结，不编造课程或会议内容。课本和讲义仅作为独立资料引用。';
  const source=serverName?`请使用 ${serverName} 这份 MCP 连接。`:'请使用已授权的 Voicecan 录音 MCP。';
  if(mode==='metadata') return source+'只查询设备和录音列表，不申请下载链接，也不声称已经读取音频或完成总结。若我要总结，请提示回平台选择“读取录音，用于后续处理”并完成授权。';
  const selection = recordingId
    ? `用 voicecan.recordings.get 确认录音 ${JSON.stringify(recordingId)}，只处理这一条。用 voicecan.recordings.create_download_link 为此 ID 申请临时链接并读取音频。`
    : '按设备和日期列出已同步录音，等我选一条。';
  return [
    source + selection,
    '检查格式和解码工具。用临时链接流式下载，校验大小和 SHA-256，用完撤销链接。链接和凭据请保密。格式未知时按平台的 LC3 流程检查文件头，解码失败就停止。',
    '优先本地转写，上传录音到其他服务前先征得我同意。总结主题、要点和明确待办，标出回听时间点。没有可靠语音时，说明哪些内容听不清。在当前目录保存来源 ID、转写和总结。',
  ].join('\n');
}
