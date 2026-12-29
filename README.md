# Customer inquiry service (AWS CDK, TypeScript)

Saves a customer inquiry through an HTTP API, then emails the admin about it in the background.

## Workflow

```mermaid
flowchart TD
    Client([Client])
    API["API Gateway HTTP API<br/>POST /customers"]
    Save["saveCustomer<br/>(Lambda)"]
    Table[("CustomersTable<br/>(DynamoDB)")]
    Queue[["CreateCustomerQueue<br/>(SQS)"]]
    Process["processCustomers<br/>(Lambda)"]
    DLQ[["CreateCustomerDLQ<br/>(SQS, kept 7 days)"]]
    SES["Amazon SES"]
    Admin([Admin inbox])

    Client -->|"1. customer, customerType"| API
    API -->|"2. invoke"| Save
    Save -->|"3. save customer"| Table
    Save -->|"4. queue message"| Queue
    Save -.->|"5. 200, or 400 if the input is invalid"| Client
    Queue -->|"6. batch of up to 10"| Process
    Process -->|"7. one email per message"| SES
    SES --> Admin
    Process -.->|"failed messages only"| Queue
    Queue -.->|"after 3 failed attempts"| DLQ
```

1. The client sends `POST /customers`, and API Gateway invokes `saveCustomer`.
2. `saveCustomer` validates the body, saves the customer to DynamoDB, queues a message and responds. The client does not wait for the email.
3. SQS invokes `processCustomers` with up to 10 messages, and it sends one email per message through SES.
4. Only failed messages are retried. After 3 failed attempts, a message moves to the dead-letter queue.

Example request body:

```json
{
  "customer": { "name": "Jane" },
  "customerType": ["Item A", "Item B"]
}
```

## Project layout

The `cdk.json` file tells the CDK Toolkit how to execute your app.

## Useful commands

- `npm run build` type-check the project
- `npm run watch` watch for changes and type-check
- `npm run test` perform the jest unit tests
- `npx cdk deploy` deploy this stack to your default AWS account/region
- `npx cdk diff` compare deployed stack with current state
- `npx cdk synth` emits the synthesized CloudFormation template
- `aws logs tail /aws/lambda/<stack-name> --follow` check the Cloudwatch logs of the Lambda function

## Verify Email

```bash
# verify email address from mail box
aws ses verify-email-identity --email-address YOUR_OWN_EMAIL_ADDRESS
# verify email address from terminal json output
aws ses get-identity-verification-attributes --identities YOUR_OWN_EMAIL_ADDRESS
```
