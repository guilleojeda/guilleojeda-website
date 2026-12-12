import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const templatePath = new URL("../infra/audience-aurora-template.json", import.meta.url);

function resourcesOfType(resources, type) {
  return Object.entries(resources).filter(([, resource]) => resource?.Type === type);
}

function oneResourceOfType(resources, type) {
  const found = resourcesOfType(resources, type);
  assert.equal(found.length, 1, `expected one ${type}`);
  return found[0];
}

function referencesResource(value, logicalId) {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some((item) => referencesResource(item, logicalId));
  if (value.Ref === logicalId) return true;
  if (Array.isArray(value["Fn::GetAtt"]) && value["Fn::GetAtt"][0] === logicalId) return true;
  const sub = Array.isArray(value["Fn::Sub"]) ? value["Fn::Sub"][0] : value["Fn::Sub"];
  if (typeof sub === "string" && new RegExp(`\\$\\{${logicalId}(?:\\.[A-Za-z0-9]+)?\\}`).test(sub)) return true;
  return Object.values(value).some((item) => referencesResource(item, logicalId));
}

test("F1 deploys one private Aurora Serverless v2 writer in an independent stack", () => {
  const template = JSON.parse(readFileSync(templatePath, "utf8"));
  const resources = template.Resources ?? {};
  const [clusterId, cluster] = oneResourceOfType(resources, "AWS::RDS::DBCluster");
  const [, instance] = oneResourceOfType(resources, "AWS::RDS::DBInstance");
  const [subnetGroupId, subnetGroup] = oneResourceOfType(resources, "AWS::RDS::DBSubnetGroup");
  const [securityGroupId, securityGroup] = oneResourceOfType(resources, "AWS::EC2::SecurityGroup");
  const clusterProperties = cluster.Properties ?? {};
  assert.ok(["Snapshot", "Retain"].includes(cluster.UpdateReplacePolicy),
    "replacing a cluster must preserve its volume or a snapshot");
  assert.ok(cluster.DeletionPolicy === undefined ||
    ["Snapshot", "Retain", "RetainExceptOnCreate"].includes(cluster.DeletionPolicy),
    "stack deletion must preserve previously installed data");
  const instanceProperties = instance.Properties ?? {};
  const scaling = clusterProperties.ServerlessV2ScalingConfiguration ?? {};

  assert.equal(clusterProperties.Engine, "aurora-postgresql");
  assert.equal(clusterProperties.EnableHttpEndpoint, true, "RDS Data API HTTPS must be enabled");
  assert.equal(scaling.MinCapacity, 0, "the writer must be able to pause at zero ACUs");
  // The deployed check reads effective RDS settings for CloudFormation parameters.
  for (const [name, expected] of [["SecondsUntilAutoPause", 300], ["MaxCapacity", 2]]) {
    const value = scaling[name];
    if (typeof value === "number" || typeof value === "string") {
      assert.equal(Number(value), expected, `${name} must match the phase 1 configuration`);
    }
  }
  assert.equal(clusterProperties.ManageMasterUserPassword, true,
    "RDS must manage the master credential in Secrets Manager");
  assert.equal(Object.hasOwn(clusterProperties, "MasterUserPassword"), false,
    "the template must not supply a password value");
  assert.equal(clusterProperties.StorageEncrypted, true, "Aurora storage must be encrypted");
  if (clusterProperties.BackupRetentionPeriod !== undefined && typeof clusterProperties.BackupRetentionPeriod !== "object") {
    assert.ok(Number(clusterProperties.BackupRetentionPeriod) >= 1,
      "PITR needs automated backups; omission retains the Aurora default");
  }

  if (typeof clusterProperties.StorageType === "string") {
    assert.equal(clusterProperties.StorageType, "aurora", "F1 uses Aurora Standard storage");
  }
  if (typeof clusterProperties.EngineVersion === "string") {
    const version = clusterProperties.EngineVersion.match(/^(\d+)\.(\d+)(?:\.|$)/);
    assert.ok(version, "a fixed Aurora PostgreSQL engine version must include major and minor numbers");
    const major = Number(version[1]);
    const minor = Number(version[2]);
    assert.ok(major >= 15, "Aurora PostgreSQL must be version 15 or newer");
    if (major === 15) assert.ok(minor >= 7, "Aurora PostgreSQL 15.7 or newer supports zero-ACU auto-pause");
    if (major === 16) assert.ok(minor >= 3, "Aurora PostgreSQL 16.3 or newer supports zero-ACU auto-pause");
  }

  assert.equal(instanceProperties.Engine, "aurora-postgresql");
  assert.equal(instanceProperties.DBInstanceClass, "db.serverless");
  assert.equal(instanceProperties.PubliclyAccessible, false, "the only writer must have a private address");
  assert.ok(referencesResource(instanceProperties.DBClusterIdentifier, clusterId),
    "the writer instance must join this cluster");
  assert.ok(referencesResource(clusterProperties.DBSubnetGroupName, subnetGroupId),
    "the cluster must use the DB subnet group declared in this template");
  assert.ok(referencesResource(clusterProperties.VpcSecurityGroupIds, securityGroupId),
    "the cluster must use its own security group");
  const subnetIds = subnetGroup.Properties?.SubnetIds;
  assert.ok(Array.isArray(subnetIds) ? subnetIds.length > 0 : Boolean(subnetIds),
    "the DB subnet group must use selected existing subnets");
  assert.ok(securityGroup.Properties?.VpcId, "the security group must attach to the selected existing VPC");
  const ingress = securityGroup.Properties.SecurityGroupIngress;
  assert.ok(ingress === undefined || (Array.isArray(ingress) && ingress.length === 0),
    "Data API access does not need a direct inbound database rule");
  assert.equal(resourcesOfType(resources, "AWS::SecretsManager::Secret").length, 0,
    "RDS creates the managed credential without a second secret resource");
  for (const { Type } of Object.values(resources)) {
    assert.doesNotMatch(Type, /^(?:Custom::|AWS::CloudFormation::CustomResource$)/);
    assert.doesNotMatch(Type, /^AWS::(?:IAM|Lambda|CloudFront|ApiGateway|Route53|S3)::/,
      "the database stack must not modify application roles, routing or content");
    assert.doesNotMatch(Type, /^AWS::EC2::(?:VPC|NatGateway|VPCEndpoint|Route|RouteTable|SecurityGroupIngress)$/,
      "Data API does not require new network services or inbound access");
  }
});
