// Keeps one panel's failure from blanking the whole editor: the panel says so and offers to try again.

import { Component, type ReactNode } from "react";

export class Boundary extends Component<{ name: string; children: ReactNode }, { error: Error | null }> {
    state: { error: Error | null } = { error: null };
    static getDerivedStateFromError(error: Error) {
        return { error };
    }
    componentDidCatch(error: Error) {
        console.error(`[${this.props.name}]`, error);
    }
    render() {
        if (!this.state.error) return this.props.children;
        return (
            <div className="empty" role="alert">
                <h4>The {this.props.name} hit a problem</h4>
                <p className="mono" style={{ margin: "6px 0 12px", overflowWrap: "anywhere" }}>
                    {this.state.error.message}
                </p>
                <button className="btn solid" onClick={() => this.setState({ error: null })}>
                    Try again
                </button>
            </div>
        );
    }
}
