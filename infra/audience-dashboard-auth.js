var crypto = require("crypto");

function unauthorized() {
  return {
    statusCode: 401,
    statusDescription: "Unauthorized",
    headers: {
      "www-authenticate": { value: 'Basic realm="Audience dashboard"' },
      "cache-control": { value: "no-store" }
    }
  };
}

function digestMatches(value) {
  var expected = "${AudienceBasicSha256Verifier}";
  var digest = crypto.createHash("sha256").update(value, "utf8").digest("hex");
  var mismatch = 0;
  for (var index = 0; index < expected.length; index += 1) {
    mismatch |= expected.charCodeAt(index) ^ digest.charCodeAt(index);
  }
  return digest.length === expected.length && mismatch === 0;
}

function hasValidBasicAuthorization(authorization) {
  if (!authorization || typeof authorization.value !== "string") {
    return false;
  }
  if (authorization.multiValue !== undefined &&
      (!Array.isArray(authorization.multiValue) || authorization.multiValue.length > 0)) {
    return false;
  }

  var value = authorization.value;
  if (value.slice(0, 6).toLowerCase() !== "basic ") {
    return false;
  }

  var encodedCredentials = value.slice(6);
  if (encodedCredentials.length === 0 ||
      encodedCredentials.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encodedCredentials)) {
    return false;
  }

  var credentials;
  try {
    credentials = Buffer.from(encodedCredentials, "base64").toString("utf8");
    if (Buffer.from(credentials, "utf8").toString("base64") !== encodedCredentials) {
      return false;
    }
  } catch (error) {
    return false;
  }

  if (credentials.slice(0, 9) !== "audience:") {
    return false;
  }
  return digestMatches(credentials);
}

function handler(event) {
  var request = event.request;
  if (!hasValidBasicAuthorization(request.headers && request.headers.authorization)) {
    return unauthorized();
  }

  delete request.headers.authorization;
  delete request.headers["x-api-key"];
  return request;
}
