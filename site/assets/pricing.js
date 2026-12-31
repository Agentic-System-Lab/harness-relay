// Paddle Billing checkout + post-checkout license key claim for site/pricing/ and site/zh-TW/pricing/.
// Replace PADDLE_CLIENT_TOKEN and the Price IDs below with your live (or sandbox) Paddle Billing values
// before going live, and set PADDLE_ENV = 'sandbox' while testing in Paddle Sandbox.

export const PADDLE_CONFIG = {
  environment: 'production', // 'sandbox' | 'production'
  clientToken: '', // e.g. 'live_...' or 'test_...'
  prices: {
    pro_monthly: '', // e.g. 'pri_01...'
    pro_perpetual: '', // e.g. 'pri_01...'
  },
  licenseApiUrl: 'https://license.harnessrelay.app',
};

const CLAIM_POLL_MS = 1800;
const CLAIM_MAX_TRIES = 15;

function initPricing() {
  const buttons = document.querySelectorAll('[data-paddle-plan]');
  const statusEl = document.getElementById('checkout-status');
  const claimBox = document.getElementById('claim-box');
  const keyOut = document.getElementById('claimed-key');
  const copyBtn = document.getElementById('copy-claimed-key');
  const isZh = document.documentElement.lang.toLowerCase().startsWith('zh');

  const setStatus = (msg, isError = false) => {
    if (!statusEl) return;
    statusEl.textContent = msg;
    statusEl.hidden = !msg;
    statusEl.style.color = isError ? 'var(--warn, #c2410c)' : '';
  };

  async function pollClaim(transactionId, email) {
    for (let i = 0; i < CLAIM_MAX_TRIES; i++) {
      try {
        const res = await fetch(`${PADDLE_CONFIG.licenseApiUrl}/v1/checkout/claim`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ transactionId, email }),
        });
        if (res.status === 202) {
          await new Promise((r) => setTimeout(r, CLAIM_POLL_MS));
          continue;
        }
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.licenseKey) {
          if (keyOut) keyOut.textContent = data.licenseKey;
          if (claimBox) claimBox.hidden = false;
          setStatus(
            isZh
              ? '付款已完成！請複製下方授權碼並貼到 Harness Relay 的「設定 → 進階 → 方案與授權」。'
              : 'Payment complete! Copy your license key below and paste it in Harness Relay → Settings → Advanced → Plan & license.',
          );
          return;
        }
        setStatus(
          data.error ||
            (isZh
              ? '付款已完成，請至購買信箱查看你的授權碼。'
              : 'Payment complete. Check your purchase email receipt for your license key.'),
        );
        return;
      } catch {
        await new Promise((r) => setTimeout(r, CLAIM_POLL_MS));
      }
    }
    setStatus(
      isZh ? '付款已完成，授權碼正在寄送至你的購買信箱。' : 'Payment complete — your license key is on its way to your email inbox.',
    );
  }

  if (copyBtn && keyOut) {
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(keyOut.textContent || '');
        copyBtn.textContent = isZh ? '已複製' : 'Copied';
        setTimeout(() => {
          copyBtn.textContent = isZh ? '複製授權碼' : 'Copy key';
        }, 2000);
      } catch {
        /* clipboard unavailable */
      }
    });
  }

  let paddleReady = false;
  if (typeof window !== 'undefined' && window.Paddle && PADDLE_CONFIG.clientToken) {
    if (PADDLE_CONFIG.environment === 'sandbox') window.Paddle.Environment.set('sandbox');
    window.Paddle.Initialize({
      token: PADDLE_CONFIG.clientToken,
      eventCallback: (ev) => {
        if (ev?.name === 'checkout.completed') {
          const txId = ev.data?.transaction_id;
          const email = ev.data?.customer?.email;
          if (txId && email) {
            setStatus(isZh ? '付款成功，正在產生你的 Pro 授權碼…' : 'Payment received — generating your Pro license key…');
            void pollClaim(txId, email);
          }
        }
      },
    });
    paddleReady = true;
  }

  for (const btn of buttons) {
    btn.addEventListener('click', () => {
      const plan = btn.getAttribute('data-paddle-plan');
      const priceId = plan ? PADDLE_CONFIG.prices[plan] : '';
      if (!paddleReady || !priceId) {
        setStatus(
          isZh
            ? 'Paddle 結帳尚未設定正式 Price ID，請先於 site/assets/pricing.js 填入 Paddle clientToken 與 price IDs。'
            : 'Paddle Checkout is not configured yet. Add your Paddle clientToken and price IDs in site/assets/pricing.js.',
          true,
        );
        return;
      }
      setStatus('');
      const themeAttr = document.documentElement.getAttribute('data-theme');
      const isDark =
        themeAttr === 'dark' ||
        (!themeAttr && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches);
      window.Paddle.Checkout.open({
        items: [{ priceId, quantity: 1 }],
        settings: {
          displayMode: 'overlay',
          theme: isDark ? 'dark' : 'light',
          locale: isZh ? 'zh-Hant' : 'en',
        },
      });
    });
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initPricing);
  else initPricing();
}
