import * as cdk from "aws-cdk-lib/core";
import { Construct } from "constructs";
import * as sqs from "aws-cdk-lib/aws-sqs";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as lambdaEventSource from "aws-cdk-lib/aws-lambda-event-sources";
import { join } from "path";
import * as apigwv2 from "aws-cdk-lib/aws-apigatewayv2";
import { HttpLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as iam from "aws-cdk-lib/aws-iam";
import { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";

export class AwsCdkSqsSes102Stack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);
    // create sqs queue
    const createCustomerQueue = new sqs.Queue(this, "CreateCustomerQueue", {
      queueName: "CreateCustomerQueue",
      visibilityTimeout: cdk.Duration.seconds(45),
      deadLetterQueue: {
        queue: new sqs.Queue(this, "CreateCustomerDLQ", {
          retentionPeriod: cdk.Duration.days(7),
        }),
        maxReceiveCount: 3,
      },
    });
    // create an sqs event source
    const lambdaSQSEventSource = new lambdaEventSource.SqsEventSource(createCustomerQueue, {
      batchSize: 10,
      enabled: true,
      reportBatchItemFailures: true,
    });
    // create lambda for processing customers from sqs queue
    const processCustomersLambda = new NodejsFunction(this, "ProcessCustomers", {
      runtime: lambda.Runtime.NODEJS_LATEST,
      entry: join(__dirname, "../lambdas/handler.ts"),
      handler: "processCustomers",
      timeout: cdk.Duration.seconds(7),
      environment: { ADMIN_EMAIL_ADDRESS: process.env.ADMIN_EMAIL_ADDRESS || "" },
    });
    // add/create event source to the saveCustomerLambda function so that lambda can pool to processCustomers
    processCustomersLambda.addEventSource(lambdaSQSEventSource);
    // add/create policy to the lambda role so that it can access ses to send email
    processCustomersLambda.addToRolePolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ["ses:*"],
        resources: ["*"],
        sid: "SendEmailPolicySid",
      }),
    );
    // Create DynamoDB table
    const customersTable = new dynamodb.Table(this, "CustomersTable", {
      tableName: "CustomersTable",
      partitionKey: {
        name: "id",
        type: dynamodb.AttributeType.STRING,
      },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.DEFAULT,
      pointInTimeRecovery: false,
    });
    // create lambda for saving customers to dynamodb
    const saveCustomerLambda = new NodejsFunction(this, "SaveCustomerLambda", {
      runtime: lambda.Runtime.NODEJS_LATEST,
      entry: join(__dirname, "../lambdas/handler.ts"),
      handler: "saveCustomer",
      memorySize: 256, // 256MB for the memory control ~
      timeout: cdk.Duration.seconds(10), // 10 seconds for the timeout control ~
      environment: {
        CUSTOMERS_TABLE_NAME: customersTable.tableName,
        CUSTOMER_PROCESSING_QUEUE_URL: createCustomerQueue.queueUrl,
        ADMIN_EMAIL_ADDRESS: process.env.ADMIN_EMAIL_ADDRESS || "",
      },
    });
    // add/create policy to the lambda role so that it can access dynamodb
    // saveCustomerLambda.addToRolePolicy(
    //   new iam.PolicyStatement({
    //     effect: iam.Effect.ALLOW,
    //     actions: ["dynamodb:*"],
    //     resources: ["*"],
    //     sid: "SaveCustomerPolicySid",
    //   }),
    // );
    customersTable.grantWriteData(saveCustomerLambda);
    createCustomerQueue.grantSendMessages(saveCustomerLambda);
    // Create API gateway endpoint
    const restApi = new apigwv2.HttpApi(this, "EmailServiceApi");

    restApi.addRoutes({
      path: "/customers",
      methods: [apigwv2.HttpMethod.POST],
      integration: new HttpLambdaIntegration("SaveCustomerIntegration", saveCustomerLambda),
    });

    new cdk.CfnOutput(this, "EmailServiceApiUrl", {
      value: `${restApi.apiEndpoint}/customers`,
    });
  }
}
