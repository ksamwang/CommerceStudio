export function connectionError(message = '') {
  if (/specified native messaging host not found/i.test(message))
    return 'Chrome 未找到本机通信组件。请在项目目录运行 pnpm browser:install，然后重新点击连接；仍失败时运行 pnpm browser:doctor 检查注册。';
  if (/access to the specified native messaging host is forbidden/i.test(message))
    return '当前扩展无权连接本机组件。请重新运行 pnpm browser:install，并核对下方扩展 ID。';
  if (
    /native host has exited|native messaging host disconnected|error when communicating/i.test(
      message,
    )
  )
    return '本机通信组件已退出或连接断开。请先启动 CommerceStudio，再点击连接；仍失败时运行 pnpm browser:doctor。';
  if (/failed to start specified native messaging host/i.test(message))
    return '浏览器无法启动本机通信组件。请运行 pnpm browser:install 修复组件，再运行 pnpm browser:doctor 检查。';
  return message;
}
