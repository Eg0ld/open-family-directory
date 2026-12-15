# No stored keys on Vercel

The [deploy guide](deploy-your-own.md) puts a Firebase private key, and a mail
password if you send the monthly email, in Vercel's settings. Both work until
someone deletes them, so a copy that leaks is a copy that works. This page
replaces them with short-lived sign-ins: Vercel vouches for your site, and
Google and Amazon let it in for a few minutes at a time.

| Setting | What it is |
|---|---|
| `GCP_WORKLOAD_PROVIDER` | where Google checks Vercel's word, a name like `projects/123/locations/global/workloadIdentityPools/vercel/providers/family` |
| `GCP_SERVICE_ACCOUNT` | the Firebase service account your site acts as |
| `SES_ROLE_ARN` | the Amazon role that sends the monthly email |
| `SES_REGION` | the region your domain is verified in |

None of them is a secret.

It is optional, and you can do either half alone. It needs a terminal with
[`gcloud`](https://cloud.google.com/sdk/docs/install) (and, for the mail half,
[`aws`](https://aws.amazon.com/cli/)).

First, in Vercel: your project → **Settings → Security → Secure backend access
with OIDC federation** is on, with the issuer mode **Team**. Note your team's
address name (`vercel.com/<team>`) and the project's name.

```bash
TEAM=your-team              # from vercel.com/<team>
SITE=your-vercel-project
PROJECT=your-firebase-project-id
SUB="owner:$TEAM:project:$SITE:environment"
```

## Firebase

`SERVICE_ACCOUNT` is the `client_email` in the file of the guide's step 1.6.

```bash
SERVICE_ACCOUNT=firebase-adminsdk-xxxxx@$PROJECT.iam.gserviceaccount.com
NUMBER=$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')

gcloud services enable iamcredentials.googleapis.com sts.googleapis.com --project "$PROJECT"
gcloud iam workload-identity-pools create vercel --project "$PROJECT" --location global
gcloud iam workload-identity-pools providers create-oidc family --project "$PROJECT" --location global \
  --workload-identity-pool vercel \
  --issuer-uri "https://oidc.vercel.com/$TEAM" --allowed-audiences "https://vercel.com/$TEAM" \
  --attribute-mapping "google.subject=assertion.sub" \
  --attribute-condition "assertion.sub in ['$SUB:production', '$SUB:preview']"
gcloud iam service-accounts add-iam-policy-binding "$SERVICE_ACCOUNT" --project "$PROJECT" \
  --role roles/iam.workloadIdentityUser \
  --member "principalSet://iam.googleapis.com/projects/$NUMBER/locations/global/workloadIdentityPools/vercel/*"

echo "GCP_WORKLOAD_PROVIDER = projects/$NUMBER/locations/global/workloadIdentityPools/vercel/providers/family"
echo "GCP_SERVICE_ACCOUNT   = $SERVICE_ACCOUNT"
```

Leave `development` out of the condition: anyone signed in to your Vercel
account on a computer can get a development token.

Add the two printed lines in Vercel → **Settings → Environment Variables** and
redeploy. With both set, the private key is not read, even while it is still
there. When sign-in, the tree and the admin screens work, delete
`FIREBASE_ADMIN_PRIVATE_KEY` and `FIREBASE_ADMIN_CLIENT_EMAIL` from Vercel,
then the key itself: Firebase → **Project settings → Service accounts → Manage
service account permissions →** the account **→ Keys**. Keep
`FIREBASE_ADMIN_PROJECT_ID`; it is only a name.

Running a local copy or the import script still needs a key: make one for that
and delete it afterwards.

## The monthly email, through Amazon SES

For a site that already sends through SES. The role may send from your domain
and read the suppression list, and nothing else.

```bash
DOMAIN=yourfamily.com       # verified in SES
REGION=us-east-1            # where it is verified
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)

aws iam create-open-id-connect-provider --url "https://oidc.vercel.com/$TEAM" \
  --client-id-list "https://vercel.com/$TEAM"
aws iam create-role --role-name family-directory-mail --assume-role-policy-document "{
  \"Version\": \"2012-10-17\", \"Statement\": [{ \"Effect\": \"Allow\",
  \"Principal\": { \"Federated\": \"arn:aws:iam::$ACCOUNT:oidc-provider/oidc.vercel.com/$TEAM\" },
  \"Action\": \"sts:AssumeRoleWithWebIdentity\", \"Condition\": { \"StringEquals\": {
    \"oidc.vercel.com/$TEAM:aud\": \"https://vercel.com/$TEAM\",
    \"oidc.vercel.com/$TEAM:sub\": \"$SUB:production\" } } }] }"
aws iam put-role-policy --role-name family-directory-mail --policy-name mail --policy-document "{
  \"Version\": \"2012-10-17\", \"Statement\": [
  { \"Effect\": \"Allow\", \"Action\": [\"ses:SendEmail\", \"ses:SendRawEmail\"],
    \"Resource\": \"arn:aws:ses:$REGION:$ACCOUNT:identity/$DOMAIN\" },
  { \"Effect\": \"Allow\", \"Action\": [\"ses:ListSuppressedDestinations\", \"ses:GetAccount\", \"ses:GetEmailIdentity\"],
    \"Resource\": \"*\" }] }"

echo "SES_ROLE_ARN = arn:aws:iam::$ACCOUNT:role/family-directory-mail"
echo "SES_REGION   = $REGION"
```

If a default configuration set is attached to the domain in SES, add its
address (`arn:aws:ses:<region>:<account>:configuration-set/<name>`) to the
first statement's `Resource` as a list.

Add the two lines in Vercel for **Production only** and redeploy; keep
`SMTP_FROM_EMAIL` and the other names. Then **Admin → Monthly Email Management
→ Send a test**. When it arrives, delete `SMTP_USER`, `SMTP_PASSWORD`,
`SES_ACCESS_KEY_ID` and `SES_SECRET_ACCESS_KEY` from Vercel and the two IAM
users from Amazon.
