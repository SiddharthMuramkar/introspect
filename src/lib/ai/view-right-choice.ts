/**
 * The Tutor tells the server which choice of a new Scenario Walkthrough is right (#167). The mark is
 * for the checks only: take it out before the call is streamed, saved in the transcript or compiled.
 */

const RIGHT_CHOICE_KEYS: ReadonlySet<string> = new Set([
  'rightchoice',
  'rightchoices',
  'rightchoiceid',
  'rightchoiceids',
  'correctchoice',
  'correctchoices',
  'correctchoiceid',
  'correctchoiceids',
  'isright',
  'iscorrect',
]);

/**
 * In a call that did not parse, the mark sits inside a serialized string as a key-value pair
 * (e.g. `"rightChoiceId":"a"` or `is_right: true`), where no object key can be removed.
 * Ordinary prose such as "verify the total is correct" must never be wiped.
 */
const RIGHT_CHOICE_IN_TEXT_RE =
  /["']?(?:(?:right|correct)[_-]?choices?(?:[_-]?ids?)?|is[_-]?(?:right|correct))["']?\s*[:=]/i;

const isRightChoiceKey = (key: string) =>
  RIGHT_CHOICE_KEYS.has(key.toLowerCase().replace(/[^a-z0-9]/g, ''));

/** A copy without the mark, at any level and in any spelling the model may use. */
export function withoutRightChoices<T>(value: T): T;
export function withoutRightChoices(value: unknown): unknown {
  if (typeof value === 'string') return RIGHT_CHOICE_IN_TEXT_RE.test(value) ? '' : value;
  if (Array.isArray(value)) return value.map((item) => withoutRightChoices(item));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !isRightChoiceKey(key))
      .map(([key, item]) => [key, withoutRightChoices(item)])
  );
}
