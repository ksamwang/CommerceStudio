use commerce_connector_mock::MockConnector;
use commerce_contracts::*;
use commerce_core::CommerceService;
use commerce_storage::SqliteRepository;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::{path::PathBuf, sync::Arc};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
mod images;
mod skill_icons;
mod skills;
mod soutu;

fn params<T: DeserializeOwned>(value: Value) -> Result<T, Value> {
    serde_json::from_value(value).map_err(|e| json!({"code":-32602,"message":e.to_string()}))
}
async fn dispatch(
    service: Option<&CommerceService>,
    images: &mut images::Images,
    skills: &mut skills::Skills,
    soutu: &mut soutu::Soutu,
    method: &str,
    value: Value,
) -> Result<Value, Value> {
    if method.starts_with("soutu.") {
        return soutu.dispatch(method, value);
    }
    if method.starts_with("skill.") {
        return skills.dispatch(method, value);
    }
    if method.starts_with("image.") {
        return images.dispatch(method, value);
    }
    if method == "core.health" {
        let _: Empty = params(value)?;
        return Ok(json!(Health {
            protocol_version: 1,
            application_version: env!("CARGO_PKG_VERSION").to_owned(),
            mode: if service.is_some() {
                "listing-example"
            } else {
                "framework"
            }
            .to_owned(),
            connector: service.map(|_| "mock".to_owned()),
        }));
    }
    let service = service.ok_or_else(
        || json!({"code":-32601,"message":"Business examples are disabled in framework mode"}),
    )?;
    let result = match method {
        "product.create" => service
            .create_product(params(value)?)
            .await
            .map(|v| json!(v)),
        "task.create" => service.create_task(params(value)?).await.map(|v| json!(v)),
        "task.get" => {
            let request: TaskId = params(value)?;
            service.task(&request.task_id).await.map(|v| json!(v))
        }
        "task.list" => {
            let _: Empty = params(value)?;
            service.tasks().await.map(|v| json!(v))
        }
        "task.advance" => {
            let request: TaskId = params(value)?;
            service.advance(&request.task_id).await.map(|v| json!(v))
        }
        "task.approve" => service.approve(params(value)?).await.map(|v| json!(v)),
        _ => return Err(json!({"code":-32601,"message":"Unknown method"})),
    };
    result.map_err(|e| json!({"code":-32000,"message":e.message,"data":{"code":e.code}}))
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args == ["--schema"] {
        println!(
            "{}",
            serde_json::to_string_pretty(&schemars::schema_for!(CommerceProtocol))?
        );
        return Ok(());
    }
    let (path, framework_only) = match args.as_slice() {
        [] => (PathBuf::from(".commerce-data"), false),
        [flag] if flag == "--framework-only" => (PathBuf::from(".commerce-data"), true),
        [flag, path] if flag == "--data-dir" => (PathBuf::from(path), false),
        [flag, path, mode] if flag == "--data-dir" && mode == "--framework-only" => {
            (PathBuf::from(path), true)
        }
        _ => {
            return Err(
                "Usage: commerce-rpc [--data-dir <directory>] [--framework-only] | --schema".into(),
            );
        }
    };
    let mut images = images::Images::open(path.join("media"))?;
    let mut skills = skills::Skills::open(path.join("skills")).map_err(|e| e.to_string())?;
    let mut soutu = soutu::Soutu::open(path.join("tasks"))?;
    let example = if framework_only {
        None
    } else {
        let repository = Arc::new(SqliteRepository::open(&path.join("commerce.sqlite")).await?);
        let connector = Arc::new(MockConnector::open(&path.join("mock-platform.sqlite")).await?);
        let service = CommerceService::new(repository.clone(), connector.clone());
        Some((service, repository, connector))
    };
    let mut input = BufReader::new(tokio::io::stdin());
    let mut output = tokio::io::stdout();
    loop {
        let mut buffer = Vec::new();
        loop {
            let available = input.fill_buf().await?;
            if available.is_empty() {
                break;
            }
            let count = available
                .iter()
                .position(|b| *b == b'\n')
                .map_or(available.len(), |p| p + 1);
            if buffer.len() + count > 1_048_576 {
                return Err("RPC frame exceeds 1 MiB".into());
            }
            let complete = available[count - 1] == b'\n';
            buffer.extend_from_slice(&available[..count]);
            input.consume(count);
            if complete {
                break;
            }
        }
        if buffer.is_empty() {
            break;
        }
        let response = match serde_json::from_slice::<Value>(&buffer) {
            Err(_) => {
                json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}})
            }
            Ok(request) => {
                let id = request.get("id").cloned().unwrap_or(Value::Null);
                let valid_id = id.is_string() || id.is_number() || id.is_null();
                if request.get("jsonrpc").and_then(Value::as_str) != Some("2.0")
                    || !request.get("method").is_some_and(Value::is_string)
                    || !valid_id
                {
                    json!({"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"Invalid Request"}})
                } else {
                    let result = dispatch(
                        example.as_ref().map(|(service, _, _)| service),
                        &mut images,
                        &mut skills,
                        &mut soutu,
                        request["method"].as_str().unwrap(),
                        request.get("params").cloned().unwrap_or_else(|| json!({})),
                    )
                    .await;
                    if request.get("id").is_none() {
                        continue;
                    }
                    match result {
                        Ok(value) => json!({"jsonrpc":"2.0","id":id,"result":value}),
                        Err(value) => json!({"jsonrpc":"2.0","id":id,"error":value}),
                    }
                }
            }
        };
        output
            .write_all(serde_json::to_string(&response)?.as_bytes())
            .await?;
        output.write_all(b"\n").await?;
        output.flush().await?;
    }
    if let Some((_, repository, connector)) = example {
        connector.close().await;
        repository.close().await;
    }
    Ok(())
}
