# Snipply API (for AI agents)
Generate a key in Snipply Settings > API keys. Shown once, stored hashed. Header: `X-Snipply-Key: snip_live_...`
100 API credits/month free. Costs: AI Clipper 50/run (10 strong clips), Add Captions 5/separate video (not clipped shorts), Auto Edit 15 (Motion Graphics on/off in input), Reframe 1/clip, Thumbnail 0 (up to 173/day only if Cloudflare set up in your Snipply account, your own Cloudflare).
Example: 1 Clipper (10 clips, 50) + 5 Captions videos (25) + 1 Auto Edit (15) + 10 Reframes (10) = 100.
Limit reached: API + website say credits used for the month and show reset date = same date next month from your start date.
Endpoints: GET /api/v1/docs, GET /api/v1/usage, POST /api/v1/plan {tool,input}, POST /api/v1/fail {plan_token}, POST /api/v1/thumbnail.
Rendering runs on your computer/agent (ffmpeg + local Whisper). Snipply server only validates key/credits and returns the plan. Thumbnails run on your own Cloudflare.
Node example:
```js
const r=await fetch('https://snipply-backend-production.up.railway.app/api/v1/plan',{method:'POST',headers:{'Content-Type':'application/json','X-Snipply-Key':process.env.SNIPPLY_KEY},body:JSON.stringify({tool:'auto-edit',input:{motionGraphics:true,captionStyle:'Blueberry'}})});
console.log(await r.json()); // follow plan.steps locally with ffmpeg
```
