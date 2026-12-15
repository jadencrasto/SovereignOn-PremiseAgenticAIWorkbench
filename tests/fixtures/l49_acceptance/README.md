# L49 synthetic acceptance dataset

These five files describe fictional Meridian Process Systems equipment P-501 in the Cooling Water Transfer Unit. The data is suitable for testing the Workbench with no real operating records. Use the [Windows operator runbook](../../../docs/runbooks/L49_LOCAL_APPLICATION_ACCEPTANCE_RUNBOOK.md) and the [expected results and SHA-256 manifest](expected_results.json).

| File | Bytes | Intended application surface |
|---|---:|---|
| `P501_Technical_Specification.pdf` | 3,738 | Registered Sources, extractable prose and a ruled table |
| `P501_Maintenance_Procedure.docx` | 37,079 | Registered Sources, paragraphs and table rows |
| `P501_Operating_Register.xlsx` | 5,065 | Registered Sources, one bounded sheet with literal cells |
| `P501_Shift_Log.txt` | 332 | Registered Sources, line-based text evidence |
| `P501_Equipment_Condition.png` | 18,513 | Chat image attachment, 720 × 420 synthetic illustration |

The specification and procedure intentionally give different inspection intervals, 30 and 45 days. The register's condition value **Normal** identifies the operating condition of the sample. Its 53 °C reading exceeds the specification's stated normal upper value of 50 °C. The procedure's 122 °F reference is also 50 °C. The residue in the log and the illustrative mark in the image require human interpretation. Neither establishes a fault or a compliance result.

## Integrity and regeneration

Verify the shipped files from the repository root in PowerShell.

```powershell
$pack = 'tests/fixtures/l49_acceptance'
$manifest = Get-Content -LiteralPath "$pack/expected_results.json" -Raw | ConvertFrom-Json
foreach ($entry in $manifest.sources.PSObject.Properties) {
    $spec = $entry.Value
    $path = Join-Path $pack $spec.filename
    $file = Get-Item -LiteralPath $path -ErrorAction Stop
    $hash = (Get-FileHash -LiteralPath $path -Algorithm SHA256 -ErrorAction Stop).Hash
    if ($file.Length -ne $spec.bytes -or $hash -ine $spec.sha256) {
        throw "Fixture mismatch for $($spec.filename)"
    }
    Write-Output "Verified $($spec.filename)"
}
```

The SHA-256 values identify original fixture bytes. The directory's `.gitattributes` preserves those bytes across Git checkouts, including the TXT file's LF line endings. The application's registered source digest is its own identity. Record the actual registered source ID, revision and digest when the scenario calls for them. The printed document revisions S1 and M1 are independent of application revision numbers.

[`generate.py`](generate.py) produced the fixtures with Python 3.13.7, PyMuPDF 1.28.2, python-docx 1.2.0, openpyxl 3.1.5 and Pillow 12.3.0 using the libraries already present in the verification environment. PyMuPDF is used by the existing PDF test fixture generator and is needed only to regenerate this pack. It is unnecessary for operators importing the shipped PDF. The generator requires a new output directory and preserves the source fixtures.

```powershell
$output = Join-Path $env:TEMP ('sovereign-l49-fixtures-' + [guid]::NewGuid())
& .\.venv\Scripts\python.exe -B tests/fixtures/l49_acceptance/generate.py $output
```

The procedure and register use Office ZIP containers that can vary with library metadata or write times. Regeneration targets stable content and locators. Use the shipped bytes for the manifest hash checks. Run `python -B -m pytest -p no:cacheprovider --tb=short -q tests/backend/test_l49_3_acceptance_pack.py` to verify the shipped fixtures with the application parsers and in-process template routes.

Under the verified parser versions, the PDF and DOCX report `TEXT_OMITTED` for bounded extraction. All facts listed in the manifest were retained. The PDF table coordinates rely on the optional table parser. Vision output is model-dependent and is exercised separately in the manual runbook.
