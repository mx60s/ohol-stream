// Only the reviewed local relay implements the upstream endpoint allowlist and spend reservations.
export const model='deepseek/deepseek-v4.1-flash-1214', provider='wafer', providerName='Wafer', providerTag='wafer/us';
export const limit=120, duration=43200, label=process.env.OHOL_CLOUD_LABEL;
// The relay applies these upstream settings to explicit think requests.
export const thinkRoute=Object.freeze({
  localWindow:24576, localReserve:1900, localReasoningField:1400, localAnswerReserve:500,
  relayDeletesLocalReasoningField:true, upstreamReasoning:{effort:'medium'}, upstreamMaxTokens:65536,
  clientDeadlineS:300, transport:'non-streaming relay, completed response to game SSE'
});
