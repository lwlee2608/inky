export default function SessionArt() {
  return (
    <div className="starfield mt-6 grid h-[clamp(128px,25vw,190px)] place-items-center" aria-hidden>
      <svg className="session-art h-[42%]" viewBox="0 0 58 24" shapeRendering="crispEdges">
        <path fill="#eee" d="M4 3h20v1h1v15H3V4h1zM0 19h28v2H0z"/>
        <path fill="#888" d="M1 21h26v1H1zM11 19h6v1h-6z"/>
        <path fill="#12262a" d="M5 5h18v12H5z"/>
        <path id="session-prompt" fill="#55e6f2" d="M7 8h2v1h1v1h1v2h-1v1H9v1H7v-1h1v-1h1v-2H8V9H7z"/>
        <g fill="#55e6f2">
          <path className="signal" d="M12 12h5v2h-5z"/>
          <path className="signal" style={{ animationDelay: "0.3s" }} d="M28 11h2v2h-2z"/>
          <path className="signal" style={{ animationDelay: "0.55s" }} d="M32 11h2v2h-2z"/>
          <path className="signal" style={{ animationDelay: "0.8s" }} d="M36 11h4V9h-2V7h2v2h2v2h2v2h-2v2h-2v2h-2v-2h2v-2h-4z"/>
        </g>
        <path fill="#eee" d="M47 1h10v1h1v20h-1v1H47v-1h-1V2h1z"/>
        <path fill="#12262a" d="M47 4h10v15H47zM50 2h4v1h-4zM51 20h2v2h-2z"/>
        <use href="#session-prompt" transform="translate(43 3) scale(.75)"/>
        <path className="signal" style={{ animationDelay: "1.1s" }} fill="#55e6f2" d="M52 12h4v2h-4z"/>
      </svg>
    </div>
  );
}
