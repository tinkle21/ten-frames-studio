// Ready-to-copy samples for using the person's own machine from their own code.
const q = JSON.stringify
export const LANGS = [['python', 'Python'], ['javascript', 'JavaScript'], ['powershell', 'Windows PowerShell'], ['curl', 'Mac or Linux terminal']]
export function sample(lang, kind, { url, key, model }) {
  const base = `${url}/v1`; const image = kind === 'image'
  const body = image ? { prompt: 'a red kite over a beach', size: '1024x1024', response_format: 'b64_json' } : { model, messages: [{ role: 'user', content: 'Hello!' }] }
  const path = image ? 'images/generations' : 'chat/completions'
  if (lang === 'python') return image
    ? `import base64, requests\n\nr = requests.post(\n    ${q(`${base}/${path}`)},\n    headers={"Authorization": ${q(`Bearer ${key}`)}},\n    json=${q(body).replace(/([:,])"/g, '$1 "')},\n    timeout=1800,\n)\nr.raise_for_status()\nopen("picture.png", "wb").write(base64.b64decode(r.json()["data"][0]["b64_json"]))`
    : `# First run: pip install openai\nfrom openai import OpenAI\n\nclient = OpenAI(\n    base_url=${q(base)},\n    api_key=${q(key)},\n)\n\nresponse = client.chat.completions.create(\n    model=${q(model)},\n    messages=[{"role": "user", "content": "Hello!"}],\n)\nprint(response.choices[0].message.content)`
  if (lang === 'javascript') return `// Save as test.mjs, then run: node test.mjs\n${image ? 'import { writeFile } from "node:fs/promises";\n\n' : ''}const r = await fetch(${q(`${base}/${path}`)}, {\n  method: "POST",\n  headers: { Authorization: ${q(`Bearer ${key}`)}, "Content-Type": "application/json" },\n  body: JSON.stringify(${q(body)}),\n});\nconst out = await r.json();\n${image ? 'await writeFile("picture.png", Buffer.from(out.data[0].b64_json, "base64"));' : 'console.log(out.choices[0].message.content);'}`
  if (lang === 'powershell') return `$out = Invoke-RestMethod -Method Post -Uri "${base}/${path}" \`\n  -Headers @{ Authorization = "Bearer ${key}" } \`\n  -ContentType "application/json" -TimeoutSec 1800 \`\n  -Body '${q(body)}'\n${image ? '[IO.File]::WriteAllBytes("$PWD\\picture.png", [Convert]::FromBase64String($out.data[0].b64_json))' : '$out.choices[0].message.content'}`
  return `curl ${base}/${path} \\\n  -H "Authorization: Bearer ${key}" \\\n  -H "Content-Type: application/json" \\\n  -d '${q(body)}'${image ? ' \\\n  | python3 -c "import sys,json,base64; open(\'picture.png\',\'wb\').write(base64.b64decode(json.load(sys.stdin)[\'data\'][0][\'b64_json\']))"' : ''}`
}
