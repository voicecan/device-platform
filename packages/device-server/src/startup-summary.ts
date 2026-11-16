export type StartupSummaryInput = {
  adminUrl: string;
  deviceWsUrl: string;
  detailedLogPath: string | null;
  dataDirectory: string;
  setupPending?: boolean;
};

export function formatStartupSummary(input: StartupSummaryInput): string {
  const lines = [
    '',
    'Voicecan Device Server is ready',
    `  Admin:       ${input.adminUrl}`,
    `  Device WS:   ${input.deviceWsUrl}`,
    '  Console:     warnings and errors only',
    `  File logs:   ${input.detailedLogPath ?? 'disabled'}`,
  ];
  if (input.setupPending) {
    lines.push(
      '',
      'First-time setup is required',
      `  Data dir:     ${input.dataDirectory}`,
      '',
      `Open ${input.adminUrl} and create the first administrator.`,
      'Keep this server private until setup is complete.',
    );
  } else {
    lines.push('  Setup:       complete');
  }
  return `${lines.join('\n')}\n`;
}
