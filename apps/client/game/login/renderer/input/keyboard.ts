import { LoginIndex } from "../../GameState";
import { PASSWORD_MAX_BYTES, type LoginState } from "../../LoginState";
import type { LoginRendererHost } from "../host";

export function handleKeyInput(host: LoginRendererHost, state: LoginState, key: string, char: string) {

        if (state.loginIndex === LoginIndex.LOGIN_FORM && state.hasFields) {
            const inPassword = state.passwordForm && state.currentLoginField === 1;
            if (key === "Tab") {
                if (state.passwordForm) state.currentLoginField = inPassword ? 0 : 1;
                return true;
            }
            if (key === "Enter") {
                // Enter in the name moves on to the password; otherwise the action system submits.
                if (!state.passwordForm || inPassword) return false;
                state.currentLoginField = 1;
                return true;
            }
            if (key === "Backspace") {
                if (inPassword) state.password = state.password.slice(0, -1);
                else state.username = state.username.slice(0, -1);
                return true;
            }
            if (char.length === 1 && char.charCodeAt(0) >= 32) {
                if (inPassword) {
                    if (state.password.length < PASSWORD_MAX_BYTES) state.password += char;
                } else if (state.username.length < 320) {
                    state.username += char;
                }
                return true;
            }
        } else if (state.loginIndex === LoginIndex.AUTHENTICATOR) {
            if (key === "Backspace") {
                if (state.otp.length > 0) {
                    state.otp = state.otp.slice(0, -1);
                }
                return true;
            }
            if (char >= "0" && char <= "9") {
                if (state.otp.length < 6) {
                    state.otp += char;
                }
                return true;
            }
        } else if (state.loginIndex === LoginIndex.FORGOT_PASSWORD) {
            if (key === "Backspace") {
                if (state.username.length > 0) {
                    state.username = state.username.slice(0, -1);
                }
                return true;
            }
            if (char.length === 1 && char.charCodeAt(0) >= 32) {
                if (state.username.length < 320) {
                    state.username += char;
                }
                return true;
            }
        } else if (
            state.loginIndex === LoginIndex.DATE_OF_BIRTH &&
            state.dobEntryAvailable &&
            !state.onMobile
        ) {
            if (key === "Tab") {
                state.dobFieldIndex = (state.dobFieldIndex + 1) % 8;
                return true;
            }
            if (key === "Backspace") {
                const current = state.dobFields[state.dobFieldIndex];
                if (current && current.length > 0) {
                    state.dobFields[state.dobFieldIndex] = current.slice(0, -1);
                } else if (state.dobFieldIndex > 0) {
                    state.dobFieldIndex--;
                }
                return true;
            }
            if (char >= "0" && char <= "9") {
                const current = state.dobFields[state.dobFieldIndex] ?? "";
                if (current.length < 1) {
                    state.dobFields[state.dobFieldIndex] = current + char;
                    if (state.dobFieldIndex < 7) {
                        state.dobFieldIndex++;
                    }
                }
                return true;
            }
        }
        return false;
    
}
