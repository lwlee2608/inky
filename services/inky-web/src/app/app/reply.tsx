import { Component, memo } from "react";
import Markdown, { type Components } from "react-markdown";
import highlight from "rehype-highlight";

// Leave raw HTML as text. Never give the browser a URL from a reply.
const components: Components = {
  img: ({ alt }) => alt,
  a: ({ children }) => children,
};

// A parser or highlighter failure must not take down the rest of the chat.
class Formatted extends Component<{ text: string }> {
  state = { failed: false, text: this.props.text };
  static getDerivedStateFromError() { return { failed: true }; }
  static getDerivedStateFromProps({ text }: { text: string }, state: { text: string }) {
    return text === state.text ? null : { text, failed: false };
  }

  render() {
    const { text } = this.props;
    if (this.state.failed || /^(?:[ \t]*>){64}/m.test(text)) {
      return <p className="whitespace-pre-wrap">{text}</p>;
    }
    return <Markdown rehypePlugins={[highlight]} components={components}>{text}</Markdown>;
  }
}

export default memo(function Reply({ text }: { text: string }) {
  return <div className="pi-reply space-y-3 wrap-anywhere" dir="auto">
    <Formatted text={text} />
  </div>;
});
