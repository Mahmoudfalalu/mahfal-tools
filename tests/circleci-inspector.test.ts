import {afterEach,describe,expect,it,vi} from "vitest";
import manifest from "../tools/ci/circleci-inspector/manifest.json" with {type:"json"};
import {handleCircleCiInspector} from "../tools/ci/circleci-inspector/handler.js";
import {runTool} from "../packages/core/runner.js";
import type {ToolDefinition} from "../packages/core/types.js";

const tool:ToolDefinition={
  manifest:manifest as ToolDefinition["manifest"],
  handler:handleCircleCiInspector
};

afterEach(()=>{
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("circleci-inspector",()=>{
  it("reads test results using bearer authentication and GET only",async()=>{
    vi.stubEnv("CIRCLECI_API_TOKEN","test-secret");
    const fetchMock=vi.fn(async(_url: string,init?:RequestInit)=>new Response(
      JSON.stringify({items:[{name:"ExampleTest",result:"failure",message:"assertion failed"}]}),
      {status:200,headers:{"content-type":"application/json"}}
    ));
    vi.stubGlobal("fetch",fetchMock);

    const result=await runTool(tool,{operation:"get_tests",project_slug:"gh/acme/mobile-app",job_number:42});
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url,init]=fetchMock.mock.calls[0] as unknown as [URL,RequestInit];
    expect(String(url)).toBe("https://circleci.com/api/v2/project/gh/acme/mobile-app/42/tests");
    expect(init.method).toBe("GET");
    expect(init.redirect).toBe("error");
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer test-secret");
    expect(JSON.stringify(result)).not.toContain("test-secret");
    expect(result.result).toMatchObject({operation:"get_tests",project_slug:"gh/acme/mobile-app"});
  });

  it("uses the configured project slug for pipeline listing",async()=>{
    vi.stubEnv("CIRCLECI_API_TOKEN","test-secret");
    vi.stubEnv("CIRCLECI_PROJECT_SLUG","gh/acme/mobile-app");
    const fetchMock=vi.fn(async(_url: string)=>new Response(JSON.stringify({items:[]}),{status:200}));
    vi.stubGlobal("fetch",fetchMock);

    await runTool(tool,{operation:"list_pipelines"});
    expect(String(fetchMock.mock.calls[0][0])).toBe("https://circleci.com/api/v2/project/gh/acme/mobile-app/pipeline");
  });

  it("downloads bounded text artifacts from CircleCI artifact hosts",async()=>{
    vi.stubEnv("CIRCLECI_API_TOKEN","test-secret");
    const fetchMock=vi.fn(async(_url: string,init?:RequestInit)=>new Response("Gradle test failure details",{
      status:200,headers:{"content-type":"text/plain"}
    }));
    vi.stubGlobal("fetch",fetchMock);

    const result=await runTool(tool,{
      operation:"get_artifact",
      artifact_url:"https://12345-gh.circle-artifacts.com/0/diagnostics/unit-test-gradle.log"
    });
    const [url,init]=fetchMock.mock.calls[0] as unknown as [string,RequestInit];
    expect(String(url)).toContain("circle-artifacts.com");
    expect(init.method).toBe("GET");
    expect(new Headers(init.headers).get("Circle-Token")).toBe("test-secret");
    expect(result.result).toMatchObject({data:{content:"Gradle test failure details"}});
  });

  it("rejects non-CircleCI artifact hosts",async()=>{
    vi.stubEnv("CIRCLECI_API_TOKEN","test-secret");
    const fetchMock=vi.fn();
    vi.stubGlobal("fetch",fetchMock);
    await expect(runTool(tool,{
      operation:"get_artifact",
      artifact_url:"https://attacker.example/secret"
    })).rejects.toThrow("restricted to HTTPS CircleCI artifact hosts");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses to run when the token is missing",async()=>{
    await expect(runTool(tool,{operation:"list_pipelines",project_slug:"gh/acme/mobile-app"}))
      .rejects.toThrow("Set CIRCLECI_API_TOKEN");
  });

  it("rejects malformed project slugs before making a request",async()=>{
    vi.stubEnv("CIRCLECI_API_TOKEN","test-secret");
    const fetchMock=vi.fn();
    vi.stubGlobal("fetch",fetchMock);

    await expect(runTool(tool,{operation:"list_pipelines",project_slug:"https://attacker.example/path"}))
      .rejects.toThrow("CircleCI project slug");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not expose CircleCI response details for authentication failures",async()=>{
    vi.stubEnv("CIRCLECI_API_TOKEN","test-secret");
    const fetchMock=vi.fn(async()=>new Response("unauthorized",{
      status:401,headers:{"content-type":"text/plain"}
    }));
    vi.stubGlobal("fetch",fetchMock);

    await expect(runTool(tool,{operation:"list_pipelines",project_slug:"gh/acme/mobile-app"}))
      .rejects.toThrow("CircleCI rejected the API token");
  });

  it("accepts a response exactly at the 5 MB limit",async()=>{
    vi.stubEnv("CIRCLECI_API_TOKEN","test-secret");

    const limit=5*1024*1024;
    const prefix='{"padding":"';
    const suffix='"}';
    const body=prefix+"x".repeat(limit-prefix.length-suffix.length)+suffix;

    expect(Buffer.byteLength(body,"utf8")).toBe(limit);

    const fetchMock=vi.fn(async()=>new Response(body,{
      status:200,
      headers:{"content-type":"application/json"}
    }));
    vi.stubGlobal("fetch",fetchMock);

    const result=await runTool(tool,{
      operation:"list_pipelines",
      project_slug:"gh/acme/mobile-app"
    });

    expect(result.result).toMatchObject({
      operation:"list_pipelines",
      project_slug:"gh/acme/mobile-app"
    });
  });

  it("rejects oversized API streams and cancels the stream",async()=>{
    vi.stubEnv("CIRCLECI_API_TOKEN","test-secret");

    const cancelMock=vi.fn();
    const stream=new ReadableStream<Uint8Array>({
      start(controller){
        controller.enqueue(new Uint8Array(5*1024*1024+1));
      },
      cancel:cancelMock
    });

    const fetchMock=vi.fn(async()=>new Response(stream,{
      status:200,
      headers:{"content-type":"application/json"}
    }));
    vi.stubGlobal("fetch",fetchMock);

    await expect(runTool(tool,{
      operation:"list_pipelines",
      project_slug:"gh/acme/mobile-app"
    })).rejects.toThrow("exceeded the 5 MB safety limit");

    expect(cancelMock).toHaveBeenCalled();
  });

});
