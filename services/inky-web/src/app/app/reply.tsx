import { Component, memo } from "react";
import Markdown from "react-markdown";
import highlight from "rehype-highlight";

// A parser or highlighter failure must not take down the rest of the chat.
class Formatted extends Component<{ text: string }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }

  render() {
    const { text } = this.props;
    if (this.state.failed || /^(?:[ \t]*>){64}/m.test(text)) {
      return <p className="whitespace-pre-wrap">{text}</p>;
    }
    // Leave raw HTML as text. Never give the browser a URL from a reply.
    return <Markdown rehypePlugins={[highlight]} components={{
      img: ({ alt }) => alt,
      a: ({ children }) => children,
    }}>{text}</Markdown>;
  }
}

export default memo(function Reply({ text }: { text: string }) {
  return <div className="pi-reply space-y-3 wrap-anywhere" dir="auto">
    <Formatted key={text} text={text} />
  </div>;
});
