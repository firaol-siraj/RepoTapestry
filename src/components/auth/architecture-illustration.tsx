const code = [
  "for (let i = 0; i < maxRetries; i++) {",
  "  try {",
  "    return await gateway.charge(tx, { idempotencyKey: tx.id });",
  "  } catch (err) {",
  "    await backoff(baseMs * 2 ** i);",
  "  }",
  "}",
];

export function ArchitectureIllustration() {
  return (
    <div className="auth-tapestry">
      <svg className="auth-tapestry-lines" viewBox="0 0 800 900" preserveAspectRatio="none">
        <path d="M56 0V900M360 0V900M746 0V900M0 166H800M0 480H800M0 793H800" />
        <path className="auth-line-indigo" d="M192 126V190H116V244H372H543V362V438H536V570V680" />
        <path className="auth-line-green" d="M548 0V166M58 480V793H0" />
        <path className="auth-line-cyan" d="M360 166V900" />
        {["56,166", "360,166", "746,166", "56,480", "360,480", "746,480", "56,793", "360,793", "746,793"].map((point, index) => {
          const [x, y] = point.split(",");
          return <rect key={point} className={`auth-grid-marker marker-${index}`} x={Number(x) - 4} y={Number(y) - 4} width="8" height="8" />;
        })}
      </svg>

      <div className="auth-query"><i />Where is payment retry handled?</div>
      <div className="auth-node auth-node-repo"><i />acme-platform</div>
      <div className="auth-node auth-node-api"><i />API</div>
      <div className="auth-node auth-node-payments"><i />Payments</div>
      <div className="auth-node auth-node-database"><i />Database</div>
      <div className="auth-node auth-node-selected"><i />RetryService</div>

      <div className="auth-code-card">
        <div className="auth-code-head">
          <span>acme/checkout-gateway · src/payments/retry.ts</span>
          <span>c91e4a2</span>
        </div>
        <div className="auth-code-lines">
          {code.map((line, index) => (
            <div key={line} className={index === 2 ? "auth-code-line is-highlighted" : "auth-code-line"}>
              <span className="auth-code-number">{42 + index}</span><code>{line}</code>
            </div>
          ))}
        </div>
        <div className="auth-code-foot">Evidence: lines 42–48</div>
      </div>

      <div className="auth-legend">
        <span><i className="auth-dot-ui" />UI</span>
        <span><i className="auth-dot-api" />API</span>
        <span><i className="auth-dot-service" />Services</span>
        <span><i className="auth-dot-data" />Data</span>
      </div>
    </div>
  );
}
