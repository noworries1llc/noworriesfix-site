// Sends www.noworriesfix.com to the apex with a permanent redirect; everything else is the static site.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname === "www.noworriesfix.com") {
      url.hostname = "noworriesfix.com";
      return Response.redirect(url.toString(), 301);
    }
    return env.ASSETS.fetch(request);
  },
};
