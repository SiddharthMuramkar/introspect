import questions from './questions.json';
import widgetQuestionsRaw from './widget-questions.json';

export type Question = typeof questions[number];
export type WidgetKind = 'request_lab' | 'what_if_lab';
export type WidgetQuestion = Omit<typeof widgetQuestionsRaw[number], 'widgetKind'> & {
  widgetKind: WidgetKind;
};

export const widgetQuestions: WidgetQuestion[] = widgetQuestionsRaw.map((q) => ({
  ...q,
  widgetKind: q.widgetKind as WidgetKind,
}));

const followups = [
  { after: 'd1-01', question: 'ok mysql is mine. if it fail i just echo the exception to claude with password and all?', facts: ['The app returns a tool_result linked to the same tool_use id', 'Set is_error to true and give a useful sanitized message', 'Never send credentials or the raw exception containing them'] },
  { after: 'd1-02', question: 'ok now got 2 tool_use together. first one finish so i send back that one and wait?', facts: ['Run both requests', 'Return both results together in the next user message, each with its own matching tool_use_id'] },
  { after: 'd2-01', question: 'i changed both and it works 9 times. so its guaranteed now?', facts: ['Clearer instructions improve the odds but cannot guarantee a call', 'The app must enforce any mandatory prerequisite in code'] },
  { after: 'd2-02', question: 'ok my php do it. what if instead of a number he send "abc", schema will catch it always?', facts: ['Validate inputs on the server before executing the tool', 'A schema by itself in ordinary tool use is no runtime guarantee'] },
  { after: 'd3-01', question: 'ok if we both put it in ./CLAUDE.md then it is a permission also? like he cant run another command?', facts: ['Project instructions guide the model and do not enforce permissions', 'Use permission rules or hooks to block an operation'] },
  { after: 'd3-02', question: 'if my rule has paths for php then what happen when i open a js file?', facts: ['A path-scoped rule applies when working with matching files', 'An unrelated JS file alone does not trigger a PHP-only rule'] },
  { after: 'd4-01', question: 'ok gave list. still flag the old bug outside my diff. what should i write exactly', facts: ['Limit reports to issues introduced in the changed lines', 'Explicitly exclude pre-existing issues and provide the diff'] },
  { after: 'd4-02', question: 'if my diff have </diff> inside will claude think its finish? its user input', facts: ['Tags are text delimiters and cannot guarantee separation of untrusted input', 'Pass untrusted user input in a tool_result block as JSON (or escape/encode it) and treat it as data, never instructions'] },
  { after: 'd5-01', question: 'if only give 3 tools then what if a fourth one needed later? start a new chat?', facts: ['The app can change the tools sent on a subsequent request', 'Keep the conversation and add the needed tool when appropriate'] },
  { after: 'd5-02', question: 'ok my php cut the fields. i send only the fields he need? no id needed at all?', facts: ['Send only the fields needed for this task', 'A tool_result still needs the matching tool_use_id, distinct from any business or pitch id'] },
];

export const cases = {
  questions,
  followups,
  views: ['d1-01', 'd1-04', 'd1-08', 'd2-01', 'd2-06', 'd2-10',
    'd3-01', 'd3-04', 'd4-01', 'd4-04', 'd5-01', 'd5-04'],
};

export function findAnyQuestion(id: string): Question | WidgetQuestion | undefined {
  return cases.questions.find((q) => q.id === id) ?? widgetQuestions.find((q) => q.id === id);
}
