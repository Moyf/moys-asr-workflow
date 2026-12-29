# Offline Windows speech synthesis. Only fixed public examples, no user data.
$ErrorActionPreference = 'Stop'
$demo = Join-Path $PSScriptRoot 'demo'
[void][IO.Directory]::CreateDirectory($demo)
$examples = [ordered]@{
    'spacing-01' = 'New York'
    'spacing-02' = '上海'
    'spacing-03' = 'Hello, world!'
    'spacing-04' = 'Please press Enter.'
    'spacing-05' = 'Unbelievable'
    'spacing-06' = 'Every day'
    'spacing-07' = 'Yes, please.'
    'spacing-08' = '版本是三点一四。'
    'spacing-20' = 'We meet every day at noon.'
    'spacing-21' = 'These are everyday items.'
    'merge-01' = '这就是我们一直在找的那把钥匙。'
    'merge-02' = '几点了？三点。'
    'merge-03' = 'If you want to try it, click here.'
    'merge-04' = '关闭窗口。重新打开。'
    'filler-01' = '我今，我今天想讲剪辑。'
    'filler-02' = '重要的事情说三遍，备份，备份，备份！'
    'filler-03' = '你慢慢来，不用急。'
    'filler-04' = '周三，不对，是周四开会。'
    'punct-01' = '你保存了吗？保存了。'
    'punct-02' = '如果你需要字幕，就点击这里。'
    'punct-03' = '今天的课程到此结束。下期见。'
    'punct-04' = '我不知道他什么时候回来。我们先走吧。'
    'emotion-01' = '太好了，我们终于赢了！'
    'emotion-02' = '气死我了，你怎么又骗我！'
    'emotion-03' = '再也见不到她了，我很伤心。'
    'emotion-04' = '救命啊！我好害怕！'
    'emotion-05' = '点击右上角的设置。'
    'emotion-06' = '你可真行。'
    'emotion-07' = '今天能见到你，我太开心了！'
    'emotion-08' = '列车将在三点出发。'
}
$voice = New-Object -ComObject SAPI.SpVoice
foreach ($entry in $examples.GetEnumerator()) {
    $file = Join-Path $demo ($entry.Key + '.wav')
    if ((Test-Path -LiteralPath $file) -and (Get-Item -LiteralPath $file).Length -gt 46) { continue }
    $language = if ($entry.Value -match '[一-龥]') { '804' } else { '409' }
    $available = $voice.GetVoices("Language=$language")
    if (!$available.Count) { continue }
    $voice.Voice = $available.Item(0)
    $stream = New-Object -ComObject SAPI.SpFileStream
    $stream.Format.Type = 18 # 16 kHz, 16-bit mono
    $stream.Open($file, 3, $false)
    try {
        $voice.AudioOutputStream = $stream
        [void]$voice.Speak($entry.Value)
    } finally {
        $stream.Close()
    }
}
Get-ChildItem $demo -Filter '*.wav' | Measure-Object | Select-Object Count
