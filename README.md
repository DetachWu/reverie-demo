# Reverie public demo

The Workbench includes **Try the courtyard · Step 3**, also available at `/?preset=courtyard`. It imports the bundled original courtyard photo, saved object selections/descriptions, and two real pre-generated Rodin GLBs into the visitor's isolated workspace. No OpenAI/Rodin key or provider call is needed to enter. Visitors can preview/download both assets, go back to edit objects, or use their Atlas key to build the world. Re-entering preserves saved edits and worlds. Bundled presets contain no provider credentials or task subscription tokens.

Visitors enter their own OpenAI, Atlas and Rodin keys in the API menu. Generation uses that visitor's keys only. No owner keys are included or read from `.env` or environment variables. Keys are stored in server memory for the visitor session; signing out clears them. A restart clears all sessions. Uploaded photos and generated projects are isolated per visitor.

Public reference worlds retain their original author credits. Community shares are a session-local preview. The anonymous demo is not a permanent account or backup service.

## Deploy

Create a GitHub repository with this directory as its root. In Render select **New → Blueprint**, connect the repository, and deploy `render.yaml`. The Docker image installs Python and browser dependencies. One server worker is required because visitor keys are held in memory. Set `REVERIE_HOSTS` to a comma-separated hostname list if using a domain outside `onrender.com`.

The free deployment has temporary storage: restarts/redeployments clear sessions and may delete generated files. Download your results after generation. Local ONNX recognition is disabled in the public workflow; OpenAI locates objects and OpenCV refines their masks. Atlas and Rodin run using the visitor's provider account.

## Run locally

Install Python 3.11 dependencies with `pip install -r requirements.txt`, run `npm ci`, then `uvicorn server:app --host 127.0.0.1 --port 8770 --workers 1 --no-access-log`.

## Credential handling

- Never commit `.env`, `.runtime`, keys, private projects or logs.
- Provider keys never appear in URLs, browser storage or returned JSON; status responses contain a mask only.
- The server needs keys to forward the visitor's authorized requests to the fixed provider API endpoints over HTTPS.
- Visitors should only enter keys into a deployment whose operator they trust.
- This demo includes no automatic paid generation, account sign-up or owner-funded quota.
