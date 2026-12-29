import { randomUUID } from "node:crypto";
import type { APIGatewayProxyEventV2, SQSBatchResponse, SQSEvent } from "aws-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { PutCommand, DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { SQSClient, SendMessageCommand } from "@aws-sdk/client-sqs";
import { SendEmailCommand, SESClient } from "@aws-sdk/client-ses";

const DEFAULT_REGION = "ap-southeast-2";

const ses = new SESClient({
  region: DEFAULT_REGION,
});
const client = new DynamoDBClient({ region: DEFAULT_REGION });
const dynamoDBClient = DynamoDBDocumentClient.from(client);
const sqs = new SQSClient({
  region: DEFAULT_REGION,
});

const ADMIN_EMAIL_ADDRESS = process.env.ADMIN_EMAIL_ADDRESS;

export const saveCustomer = async (event: APIGatewayProxyEventV2) => {
  const CUSTOMERS_TABLE_NAME = process.env.CUSTOMERS_TABLE_NAME || "";
  const CUSTOMER_PROCESSING_QUEUE_URL = process.env.CUSTOMER_PROCESSING_QUEUE_URL || "";
  const { body } = event;

  if (!body) {
    return { statusCode: 400, body: JSON.stringify({ message: "Request body is required" }) };
  }

  let input;

  try {
    input = JSON.parse(body);
  } catch (error) {
    return { statusCode: 400, body: JSON.stringify({ message: "Request body is not valid JSON" }) };
  }

  if (!input?.customer?.name || !input?.customerType) {
    return { statusCode: 400, body: JSON.stringify({ message: "customer.name and customerType are required" }) };
  }

  const { customerType, customer } = input;
  const id = randomUUID();

  const customerForPost = {
    id,
    customer,
    customerItems: customerType,
  };

  const putParams = {
    TableName: CUSTOMERS_TABLE_NAME,
    Item: customerForPost,
  };

  await dynamoDBClient.send(new PutCommand(putParams));

  console.log(`saveCustomer - lambda (${id}) to dynamodb success: ${JSON.stringify(customerForPost)}`);

  // Add data into queue which will send email
  const sendMessageParams = {
    QueueUrl: CUSTOMER_PROCESSING_QUEUE_URL,
    MessageBody: JSON.stringify({ ...customerForPost, admin: ADMIN_EMAIL_ADDRESS }),
  };

  const { MessageId: messageId } = await sqs.send(new SendMessageCommand(sendMessageParams));

  console.log(`saveCustomer - lambda (${id}) to sqs success: ${messageId}`); // Check on CloudWatch Logs

  return {
    statusCode: 200,
    body: JSON.stringify({ customerForPost, messageId }),
  };
};

export const processCustomers = async (event: SQSEvent): Promise<SQSBatchResponse> => {
  const results = await Promise.allSettled(
    event.Records.map(async (record) => {
      console.log(`processCustomers - received ${record.messageId}: ${record.body}`);
      const { customer, customerItems, admin } = JSON.parse(record.body);
      const items = [customerItems].flat().join(", ");

      const sesParams = {
        Source: ADMIN_EMAIL_ADDRESS,
        Destination: {
          ToAddresses: [admin],
        },
        Message: {
          Subject: {
            Data: "New inquiry received",
            Charset: "UTF-8",
          },
          Body: {
            Text: {
              Data: `New inquiry received: ${customer.name}\nCustomer items: ${items}`,
              Charset: "UTF-8",
            },
          },
        },
      };

      await ses.send(new SendEmailCommand(sesParams));
    }),
  );
  // Retry only the messages that failed
  const batchItemFailures = results.flatMap((result, i) => {
    if (result.status === "fulfilled") {
      return [];
    }

    console.error(`Failed ${event.Records[i].messageId}`, result.reason);

    return [{ itemIdentifier: event.Records[i].messageId }];
  });

  return {
    batchItemFailures,
  };
};
