# Reverie

Turn a photograph into an editable 3D scene. Start with the osmanthus courtyard below, inspect the two reconstructed objects, then decide what belongs in the world before generating it.

<img src="presets/courtyard/photo.png" width="540" alt="Original courtyard photograph">

<img src="presets/courtyard/studio/assets/1eed07e5a1e5c885c5f6d052/preview.jpg" width="265" alt="First reconstructed object"> <img src="presets/courtyard/studio/assets/bc449a6605673b0a6e8abc3b/preview.jpg" width="265" alt="Second reconstructed object">

## Try it without an API key

Choose **Osmanthus Courtyard** on the home page, in Community or in Memories. The [online demo](https://reverie-demo.onrender.com/?preset=courtyard) and [local shortcut](http://127.0.0.1:8770/?preset=courtyard) open the two saved models. Select the tree or basketball to rotate it, choose **Download GLB** to save it, or use **Back** to see the original photo and selections. Previewing the example needs no key. Generating a new world requires your own Atlas key.

## How it works

- [Vision](vision.py) combines object detection with OpenCV mask refinement.
- [Studio](studio_api.py) connects selections to asset generation. New generations use visitor-supplied provider credentials and may incur charges.
- [Unity export](unity_export.py) prepares content for use beyond the browser.
- [Visitor sessions](public_sessions.py) isolate workspaces. Download results before leaving.

Visitors enter their own OpenAI, Atlas and Rodin keys in the API menu. Generation uses that visitor's keys only. No owner keys are included or read from `.env` or environment variables. Keys are stored in server memory for the visitor session; signing out clears them. A restart clears all sessions. Uploaded photos and generated projects are isolated per visitor.

Public reference worlds retain their original author credits. Community shares are a session-local preview. The anonymous demo is not a permanent account or backup service.

## Deploy

In Render select **New → Blueprint**, connect the repository, and deploy `render.yaml`. The Docker image installs Python and browser dependencies. One server worker is required because visitor keys are held in memory. Set `REVERIE_HOSTS` to a comma-separated hostname list if using a domain outside `onrender.com`.

The free deployment has temporary storage: restarts/redeployments clear sessions and may delete generated files. Download your results after generation. Local ONNX recognition is disabled in the public workflow; OpenAI locates objects and OpenCV refines their masks. Atlas and Rodin run using the visitor's provider account.

## Run locally

Install Python 3.11 dependencies with `pip install -r requirements.txt`, run `npm ci`, then `uvicorn server:app --host 127.0.0.1 --port 8770 --workers 1 --no-access-log`.

## Credential handling

- Never commit `.env`, `.runtime`, keys, private projects or logs.
- Provider keys never appear in URLs, browser storage or returned JSON; status responses contain a mask only.
- The server needs keys to forward the visitor's authorized requests to the fixed provider API endpoints over HTTPS.
- Visitors should only enter keys into a deployment whose operator they trust.
- This demo includes no automatic paid generation, account sign-up or owner-funded quota.
