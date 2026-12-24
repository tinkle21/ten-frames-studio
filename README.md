# Ten Frames Studio

A website that runs open-weight AI models for chat, images and video on **your own Google Colab machine**, with no notebook and no code. Sign in with Google, pick a model that fits your machine, and press start. Chats, pictures, videos, settings and model copies are saved in your own Google Drive.

This is a personal experiment, not a product.

## How it works

```
Browser ── Google sign-in, Drive, starting and stopping the machine ──> Google
   │
   └── /api/run (one small Netlify function) ──> your Colab machine
                                                   └── worker.py ──> Unsloth ──> the model
```

- **The website** is plain HTML, CSS and JavaScript, with no framework and no build step.
- **The function** (`netlify/functions/run.mjs`) passes messages to Colab, because Google's address doesn't accept calls from browsers. It stores nothing.
- **The worker** (`public/studio/worker.py`) is sent to the machine when it starts. It installs [Unsloth](https://github.com/unslothai/unsloth), loads the model, does the work and saves the results to Drive.
- **Chats, pictures, videos and settings are never stored by the site.** They are kept in the person's own Drive, in files this app made.

## Before you run your own copy

- **Use a paid Colab balance.** Google's [Colab FAQ](https://research.google.com/colaboratory/faq.html) doesn't allow free machines to be used mainly through a web page like this one, and may stop them without warning. This code does let free accounts start a machine, at their own risk. To turn that off, set `FREE_PLAN_ALLOWED` to `false` in `public/studio/models.js`.
- **Check each model's licence.** Some are for non-commercial use only.
- **You are responsible for what you make.** Google doesn't allow deepfakes on Colab.

## Set it up

1. In Google Cloud, create a project and turn on the Colab and Google Drive APIs.
2. Create an OAuth client of type *Web application* and add your site's address as an authorised JavaScript origin.
3. Put your client ID in `public/config.js`. The one in this repository only works on the original site.
4. Change the contact address in `public/privacy.html` to your own.
5. Deploy the folder to Netlify. There is nothing to build.

### Personal links (optional)

To let in only people you invite, make a long random key, keep it safe, and set the Netlify environment variable `INVITE_OWNER_HASH` to its SHA-256 in hex. Then open `/owner` on your site and enter the key. You get 100 personal links to copy, name, turn off and free up. Each belongs to the first Google account that uses it. Without the variable, the site is open to anyone.

## Security

- The Google sign-in is kept in the browser tab's memory and on the person's own machine. It lasts about an hour. The function passes it on without storing or logging it.
- The app asks for two permissions: Colab, and only the Drive files it creates.
- Model replies are shown as text, never as HTML, and a strict content security policy is set.
- "Make my link" in Settings opens the machine's Unsloth page to the internet through Cloudflare. Through that link, training, installs, command tools and models that bring their own code are blocked. The link, password and key should still never be shared.
- Unsloth is pinned to one checked commit, but its installer fetches some packages at their latest version.

Found a problem? Please report it privately, using "Report a vulnerability" in the Security tab, rather than in a public issue.

## Tests

```
node --test tests/*.test.mjs
python tests/browser_test.py <folder for screenshots>
python tests/studio_browser_test.py <folder for screenshots>
```

The browser tests need Playwright for Python. Google and Colab are simulated, so no account is used. The two worker tests need Linux and Python with `requests`; put each one in a folder beside the `worker.py` it tests (`studio_worker_test.py` also needs `public/studio/google.js`).

## Licence

[GNU AGPL v3.0](LICENSE), the same licence as Unsloth Studio, which this project runs on. If you change this code and let others use it over a network, you must offer them your source code. Each AI model has its own licence.

## Not affiliated

This project isn't connected to or endorsed by Google, Unsloth, Hugging Face or Netlify.
