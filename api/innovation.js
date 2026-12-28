import { AwsClient } from 'aws4fetch'
import { handlePrivateRequest } from '../server/innovation.js'

export default {
  async fetch(request) {
    let client
    return handlePrivateRequest(request, process.env, (url, init) => {
      client ??= new AwsClient({
        accessKeyId: process.env.INNOVATION_R2_ACCESS_KEY_ID,
        secretAccessKey: process.env.INNOVATION_R2_SECRET_ACCESS_KEY,
        service: 's3',
        region: 'auto',
        retries: 1,
      })
      return client.fetch(url, init)
    })
  },
}
