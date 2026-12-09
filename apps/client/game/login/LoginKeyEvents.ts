import { GameState, LoginIndex } from "./GameState";

/** Deliver printable and control keys in arrival order, including same-frame input. */
export function dispatchLoginKeyEvents(
  events: readonly { keyTyped: number; keyPressed: number; code: string }[],
  handleKey: (key: string, char: string) => unknown,
  submit: () => void,
): void {
  for (const event of events) {
    if (event.keyTyped === -1 && event.keyPressed >= 32) {
      handleKey("", String.fromCharCode(event.keyPressed));
    } else if (event.code === "Tab" || event.code === "Backspace") {
      handleKey(event.code, "");
    } else if (event.code === "Enter" || event.code === "NumpadEnter") {
      // The focused field may consume Enter.
      if (handleKey("Enter", "") !== true) submit();
    }
  }
}

/** Interleave the frame's click with keys, preserving their arrival order. */
export function dispatchLoginFrameEvents(
  events: readonly { keyTyped: number; keyPressed: number; code: string; sequence?: number }[],
  clickSequence: number | undefined,
  handleClick: () => void,
  handleKey: (key: string, char: string) => unknown,
  submit: () => void,
): void {
  let clicked = clickSequence === undefined;
  for (const event of events) {
    if (!clicked && event.sequence !== undefined && event.sequence > clickSequence!) {
      handleClick();
      clicked = true;
    }
    dispatchLoginKeyEvents([event], handleKey, submit);
  }
  if (!clicked) handleClick();
}
/** Credential submission is only available on the unobscured, idle login form. */
export function canSubmitLoginForm(gameState: GameState, state: {
  loginIndex: LoginIndex; serverListOpen: boolean; worldSelectOpen: boolean;
}): boolean {
  return (gameState === GameState.LOGIN_SCREEN || gameState === GameState.SPECIAL_LOGIN)
    && state.loginIndex === LoginIndex.LOGIN_FORM
    && !state.serverListOpen && !state.worldSelectOpen;
}

/** Enter opens the welcome screen's Existing User action without submitting credentials. */
export function canOpenLoginForm(gameState: GameState, state: {
  loginIndex: LoginIndex; serverListOpen: boolean; worldSelectOpen: boolean;
}, key: string): boolean {
  return key === "Enter"
    && (gameState === GameState.LOGIN_SCREEN || gameState === GameState.SPECIAL_LOGIN)
    && state.loginIndex === LoginIndex.WELCOME
    && !state.serverListOpen && !state.worldSelectOpen;
}
