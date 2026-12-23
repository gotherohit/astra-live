/** Understands short spoken or typed replies to what Astra Live shows on the screen. */

export type ApprovalReply = 'yes' | 'yes-for-task' | 'no' | 'no-and-more';

const CLEAR_YES = new Set(
  'yes yeah yep yup approve approved approving confirm confirmed accept allow allowed proceed continue absolutely definitely haan haanji'.split(' ')
);
/** Also said without meaning it, so they count only on their own or next to a clear yes. */
const WEAK_YES = new Set('ok okay sure alright fine correct right ya yea ha ji'.split(' '));
const FILLER = new Set(
  'please it this that the now i you can for my action one change changes command request task step them astra live thanks'.split(' ')
);
const NO_WORD = /\b(?:no|nope|not|don'?t|never|wait|stop|cancel|deny|denied|reject|nahi|nahin|mat)\b/;

function plain(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[’`]/g, "'")
    .replace(/[^\p{L}\p{M}\p{N}']+/gu, ' ')
    .trim();
}

/** Null when the words are not clearly an answer: then the card stays. */
export function parseApproval(raw: string): ApprovalReply | null {
  const text = plain(raw)
    .replace(/^no (?:problem|worries|issues?)\b ?/, '')
    .replace(/\b(?:go ahead|go for it|do it|sounds good|theek hai|thik hai|kar do|kardo)\b/g, 'approve');
  if (!text) return null;
  if (NO_WORD.test(text)) {
    if (/^(?:(?:no|nope|nahi|nahin|please|don'?t|do not|deny|denied|cancel|stop|reject|mat karo|approve|allow|do|it|this|that) ?)+$/.test(text)) return 'no';
    return /^(?:no|nope|nahi|nahin|don'?t|do not|wait|stop|cancel|deny|reject)\b/.test(text) ? 'no-and-more' : null;
  }
  const forTask =
    /^(?:(?:yes|yeah|yep|ok|okay|sure|please) )*(?:yes|allow|approve)(?: (?:it|them))?(?: (?:to )?all| everything| for (?:this|the)(?: whole| entire)? task)+(?: please)?$/;
  if (forTask.test(text)) return 'yes-for-task';
  const words = text.split(' ');
  if (words.some((w) => CLEAR_YES.has(w))) {
    return words.every((w) => CLEAR_YES.has(w) || WEAK_YES.has(w) || FILLER.has(w)) ? 'yes' : null;
  }
  return words.every((w) => WEAK_YES.has(w) || w === 'please') ? 'yes' : null;
}

const POLITE = "(?:(?:ok|okay|now|and|so|please|alright|fine|thanks|thank you|got it|can you|could you|you can|just|yes|i think) )*";
const DRAWN =
  '(?:it|this|that|them|these|those|all|everything|(?:it|this|that|them) all|(?:all )?(?:of )?(?:the|your|this|that|these|those|my)? ?(?:whole )?(?:drawings?|diagrams?|explanations?|overlay|whiteboard|board|annotations?|arrows?|notes?|sketch(?:es)?|screen))';
const CLOSE = new RegExp(
  `^${POLITE}(?:(?:close|hide|clear|erase|remove|dismiss|wipe|delete|get rid of|take away|clean)(?: ${DRAWN})?(?: (?:off|away|down|up))?(?: (?:from|on|off) (?:the|my) screen)?|(?:take|turn) (?:${DRAWN}) (?:off|away|down))(?: (?:now|please|then|thanks|thank you))*$`
);

/** "Close it", "clear the drawing": only asked while something is drawn on the screen. */
export function closesDrawing(raw: string): boolean {
  return CLOSE.test(plain(raw));
}

const ACKNOWLEDGED =
  /^(?:(?:ok|okay|got it|i got it|i see|thanks|thank you|understood|i understand|i understood|makes sense|that makes sense|cool|great|nice|perfect|alright|all good|done|i'm done|that's it|that's all|so much|very much|now|samajh gaya|samajh gayi) ?)+$/;

/** "Okay, got it": the user seems to be finished with a drawing. */
export function acknowledges(raw: string): boolean {
  return ACKNOWLEDGED.test(plain(raw));
}

/** True when the text waits for an answer, rather than politely ending with a question. */
export function isQuestion(raw: string): boolean {
  const text = raw.trim();
  if (/\b(?:anything else|something else|what(?:'s| is) next|what next|how else)\b[^?]*\?$/i.test(text)) return false;
  return (
    /[?？؟]["”')\s]*$/.test(text) ||
    /\b(?:which date|what date|travel date|check[- ]?in|please (?:specify|confirm|tell)|tell me (?:what|which|where|when|who|how)|let me know (?:what|which|where|when|who|how|if)|could you confirm|did you mean)\b/i.test(text)
  );
}
