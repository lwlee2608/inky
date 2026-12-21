import { memo } from "react";
import Markdown from "react-markdown";
import highlight from "rehype-highlight";

// Leave raw HTML as text. Never give the browser a URL from a reply.
export default memo(function Reply({ text }: { text: string }) {
  return <div className="pi-reply space-y-3 wrap-anywhere" dir="auto">
    <Markdown rehypePlugins={[highlight]} components={{
      img: ({ alt }) => alt,
      a: ({ children }) => children,
    }}>{text}</Markdown>
  </div>;
});
